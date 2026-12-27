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
                d.status,
                d.created_at,
                d.reviewed_at
            FROM client_duplicate_candidates d
            JOIN clients a
                ON a.id = d.client_id
            JOIN clients b
                ON b.id = d.matched_client_id
            WHERE d.status = 'pending'
            ORDER BY d.id DESC
            LIMIT 100
        `).all();

        return json({
            success: true,
            count: results.length,
            can_manage: canManage,
            duplicates: results
        });

    } catch (error) {
        console.error("Client duplicates API error", error);

        return json({
            success: false,
            error: "Internal server error"
        }, 500);
    }
}
