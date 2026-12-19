import {
    json,
    randomToken,
    sha256,
    sessionCookie,
    SESSION_TTL
} from "../../_lib/auth.js";

import {
    verifyPassword
} from "../../_lib/password.js";

import {
    checkLoginRateLimit
} from "../../_lib/rate-limit.js";

const DUMMY_HASH = [
    "pbkdf2-sha256",
    "600000",
    "0".repeat(64),
    "0".repeat(64)
].join("$");

export async function onRequestPost(context) {
    const { request, env } = context;

    let stage = "start";

    try {
        stage = "origin_check";

        const origin = request.headers.get("Origin");

        if (origin !== new URL(request.url).origin) {
            return json({
                success: false,
                error: "Access denied"
            }, 403);
        }

        stage = "content_type";

        const contentType =
            request.headers.get("Content-Type") || "";

        if (!contentType.toLowerCase().startsWith("application/json")) {
            return json({
                success: false,
                error: "Invalid content type"
            }, 415);
        }

        stage = "request_body";

        const raw = await request.text();

        if (raw.length > 4096) {
            return json({
                success: false,
                error: "Request too large"
            }, 413);
        }

        let body;

        try {
            body = JSON.parse(raw);
        } catch {
            return json({
                success: false,
                error: "Invalid request"
            }, 400);
        }

        if (
            !body ||
            typeof body.email !== "string" ||
            typeof body.password !== "string"
        ) {
            return json({
                success: false,
                error: "Invalid credentials"
            }, 400);
        }

        const email = body.email.trim().toLowerCase();
        const password = body.password;

        if (
            !email ||
            email.length > 254 ||
            password.length < 1 ||
            password.length > 128
        ) {
            return json({
                success: false,
                error: "Invalid credentials"
            }, 400);
        }

        stage = "ip_check";

        const ip = request.headers.get("CF-Connecting-IP");

        if (!ip) {
            return json({
                success: false,
                error: "Access denied"
            }, 403);
        }

        stage = "identifier_hashing";

        const ipHash = await sha256(ip);
        const accountHash = await sha256(email);

        stage = "rate_limit";

        const rate = await checkLoginRateLimit(
            env.DB,
            ipHash,
            accountHash
        );

        if (!rate.allowed) {
            return Response.json({
                success: false,
                error: "Too many login attempts",
                retry_after: rate.retryAfter
            }, {
                status: 429,
                headers: {
                    "Cache-Control": "no-store",
                    "Retry-After": String(rate.retryAfter),
                    "X-Content-Type-Options": "nosniff"
                }
            });
        }

        stage = "database_user_lookup";

        const user = await env.DB.prepare(`
            SELECT id, email, password_hash, is_active
            FROM admin_users
            WHERE email = ?
            LIMIT 1
        `).bind(email).first();

        stage = "password_verification";

        const valid = await verifyPassword(
            password,
            user?.password_hash || DUMMY_HASH
        );

        if (!user || user.is_active !== 1 || !valid) {
            return json({
                success: false,
                error: "Invalid credentials"
            }, 401);
        }

        stage = "session_token";

        const token = randomToken();
        const tokenHash = await sha256(token);

        const now = Math.floor(Date.now() / 1000);
        const expiresAt = now + SESSION_TTL;

        stage = "session_insert";

        await env.DB.prepare(`
            INSERT INTO admin_sessions (
                user_id,
                token_hash,
                created_at,
                expires_at,
                last_activity_at
            )
            VALUES (?, ?, ?, ?, ?)
        `).bind(
            user.id,
            tokenHash,
            now,
            expiresAt,
            now
        ).run();

        stage = "session_response";

        return Response.json({
            success: true,
            user: {
                id: user.id,
                email: user.email
            },
            expires_at: expiresAt
        }, {
            status: 200,
            headers: {
                "Set-Cookie": sessionCookie(token),
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff"
            }
        });

    } catch (error) {

        console.error("ADMIN_LOGIN_FAILURE", {
            stage,
            errorType:
                error instanceof Error
                    ? error.name
                    : "UnknownError"
        });

        return json({
            success: false,
            error: "Login service unavailable"
        }, 503);
    }
}
