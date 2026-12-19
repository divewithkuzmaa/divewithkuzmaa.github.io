const encoder = new TextEncoder();

export const SESSION_COOKIE = "__Host-dwk_session";
export const SESSION_TTL = 8 * 60 * 60;

function toHex(bytes) {
    return Array.from(new Uint8Array(bytes))
        .map(b => b.toString(16).padStart(2, "0"))
        .join("");
}

export function randomToken() {
    return toHex(
        crypto.getRandomValues(new Uint8Array(32))
    );
}

export async function sha256(value) {
    const hash = await crypto.subtle.digest(
        "SHA-256",
        encoder.encode(value)
    );

    return toHex(hash);
}

export function json(data, status = 200) {
    return Response.json(data, {
        status,
        headers: {
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff"
        }
    });
}

export function getSessionToken(request) {
    const cookies = request.headers.get("Cookie") || "";

    for (const cookie of cookies.split(";")) {
        const part = cookie.trim();
        const prefix = SESSION_COOKIE + "=";

        if (part.startsWith(prefix)) {
            const token = part.slice(prefix.length);

            return /^[a-f0-9]{64}$/.test(token)
                ? token
                : null;
        }
    }

    return null;
}

export async function getSession(request, env) {
    const token = getSessionToken(request);

    if (!token) return null;

    const tokenHash = await sha256(token);

    return await env.DB.prepare(`
        SELECT
            s.id AS session_id,
            u.id AS user_id,
            u.email
        FROM admin_sessions s
        JOIN admin_users u ON u.id = s.user_id
        WHERE s.token_hash = ?
          AND s.revoked_at IS NULL
          AND s.expires_at > unixepoch()
          AND u.is_active = 1
    `).bind(tokenHash).first();
}

export async function hasPermission(env, userId, code) {
    const result = await env.DB.prepare(`
        SELECT 1 AS allowed
        FROM admin_user_roles ur
        JOIN admin_role_permissions rp
            ON rp.role_id = ur.role_id
        JOIN admin_permissions p
            ON p.id = rp.permission_id
        JOIN admin_users u
            ON u.id = ur.user_id
        WHERE ur.user_id = ?
          AND p.code = ?
          AND u.is_active = 1
        LIMIT 1
    `).bind(userId, code).first();

    return result?.allowed === 1;
}

export function sessionCookie(token) {
    return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_TTL}`;
}

export function clearSessionCookie() {
    return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}
