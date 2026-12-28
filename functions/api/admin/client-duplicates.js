import {
    json,
    getSession,
    hasPermission
} from "../../_lib/auth.js";

export async function onRequestGet(context) {
    const { request, env } = context;

    try {
        const session = await getSession(request, env);

        if (!session) {
            return json({
                success: false,
                error: "Unauthorized"
            }, 401);
        }

        const allowed = await hasPermission(
            env,
            session.user_id,
            "clients.view"
        );

        if (!allowed) {
            return json({
                success: false,
                error: "Forbidden"
            }, 403);
        }

        const canManage = await hasPermission(
            env,
            session.user_id,
            "clients.manage"
        );

        const { results } = await env.DB.prepare(`
            SELECT
                d.id,
                d.client_id,
                a.full_name AS client_name,
                a.phone AS client_phone,
                a.email AS client_email,
                d.matched_client_id,
                b.full_name AS matched_client_name,
                b.phone AS matched_client_phone,
                b.email AS matched_client_email,
                d.match_reason,
                CASE
                    WHEN d.status = 'dismissed' THEN 'rejected'
                    ELSE d.status
                END AS status,
                d.created_at,
                d.reviewed_at
            FROM client_duplicate_candidates d
            JOIN clients a
                ON a.id = d.client_id
            JOIN clients b
                ON b.id = d.matched_client_id
            ORDER BY
                CASE
                    WHEN d.status = 'pending' THEN 0
                    ELSE 1
                END,
                d.id DESC
            LIMIT 100
        `).all();

        return json({
            success: true,
            count: results.length,
            can_manage: canManage,
            duplicates: results
        });

    } catch (error) {
        console.error("Client duplicates GET error", error);

        return json({
            success: false,
            error: "Internal server error"
        }, 500);
    }
}

export async function onRequestPatch(context) {
    const { request, env } = context;

    try {
        const session = await getSession(request, env);

        if (!session) {
            return json({
                success: false,
                error: "Unauthorized"
            }, 401);
        }

        const canView = await hasPermission(
            env,
            session.user_id,
            "clients.view"
        );

        const canManage = await hasPermission(
            env,
            session.user_id,
            "clients.manage"
        );

        if (!canView || !canManage) {
            return json({
                success: false,
                error: "Forbidden"
            }, 403);
        }

        const origin = request.headers.get("Origin");
        const expectedOrigin = new URL(request.url).origin;

        if (origin !== expectedOrigin) {
            return json({
                success: false,
                error: "Invalid origin"
            }, 403);
        }

        const contentType = (
            request.headers.get("Content-Type") || ""
        ).split(";")[0].trim().toLowerCase();

        if (contentType !== "application/json") {
            return json({
                success: false,
                error: "Unsupported content type"
            }, 415);
        }

        const rawBody = await request.text();

        if (rawBody.length > 4096) {
            return json({
                success: false,
                error: "Request too large"
            }, 413);
        }

        let body;

        try {
            body = JSON.parse(rawBody);
        } catch {
            return json({
                success: false,
                error: "Invalid JSON"
            }, 400);
        }

        if (
            !body ||
            typeof body !== "object" ||
            Array.isArray(body)
        ) {
            return json({
                success: false,
                error: "Invalid request body"
            }, 400);
        }

        const duplicateId = body.id;
        const action = body.action;

        if (
            !Number.isSafeInteger(duplicateId) ||
            duplicateId <= 0
        ) {
            return json({
                success: false,
                error: "Invalid duplicate ID"
            }, 400);
        }

        if (action !== "reject") {
            return json({
                success: false,
                error: "Unsupported action"
            }, 400);
        }

        const candidate = await env.DB.prepare(`
            SELECT
                id,
                client_id,
                matched_client_id,
                status
            FROM client_duplicate_candidates
            WHERE id = ?
        `).bind(duplicateId).first();

        if (!candidate) {
            return json({
                success: false,
                error: "Duplicate candidate not found"
            }, 404);
        }

        if (candidate.status !== "pending") {
            return json({
                success: false,
                error: "Candidate already reviewed"
            }, 409);
        }

        const result = await env.DB.prepare(`
            UPDATE client_duplicate_candidates
            SET
                status = 'dismissed',
                reviewed_at = CURRENT_TIMESTAMP
            WHERE id = ?
                AND status = 'pending'
        `).bind(duplicateId).run();

        if (result.meta.changes !== 1) {
            return json({
                success: false,
                error: "Candidate status has changed"
            }, 409);
        }

        return json({
            success: true,
            id: duplicateId,
            status: "rejected",
            message: "Duplicate candidate rejected"
        });

    } catch (error) {
        console.error("Client duplicates PATCH error", error);

        return json({
            success: false,
            error: "Internal server error"
        }, 500);
    }
}
