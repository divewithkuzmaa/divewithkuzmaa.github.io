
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
            env, session.user_id, "clients.view"
        );

        if (!allowed) {
            return json({
                success: false,
                error: "Forbidden"
            }, 403);
        }

        const canManage = await hasPermission(
            env, session.user_id, "clients.manage"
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
                    WHEN d.status = 'dismissed'
                    THEN 'rejected'
                    ELSE d.status
                END AS status,
                d.created_at,
                d.reviewed_at,
                a.archived_at AS client_archived_at,
                b.archived_at AS matched_client_archived_at
            FROM client_duplicate_candidates d
            JOIN clients a ON a.id = d.client_id
            JOIN clients b ON b.id = d.matched_client_id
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
            env, session.user_id, "clients.view"
        );

        const canManage = await hasPermission(
            env, session.user_id, "clients.manage"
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

        if (!["reject", "merge"].includes(action)) {
            return json({
                success: false,
                error: "Unsupported action"
            }, 400);
        }

        const candidate = await env.DB.prepare(`
            SELECT id, client_id, matched_client_id, status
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

        if (action === "reject") {
            const result = await env.DB.prepare(`
                UPDATE client_duplicate_candidates
                SET status = 'dismissed',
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
        }

        const primaryId = body.primary_client_id;

        if (
            !Number.isSafeInteger(primaryId) ||
            ![
                candidate.client_id,
                candidate.matched_client_id
            ].includes(primaryId)
        ) {
            return json({
                success: false,
                error: "Invalid primary client"
            }, 400);
        }

        const secondaryId =
            primaryId === candidate.client_id
                ? candidate.matched_client_id
                : candidate.client_id;

        const db = env.DB;

        const primary = await db.prepare(`
            SELECT *
            FROM clients
            WHERE id = ?
              AND archived_at IS NULL
              AND merged_into_client_id IS NULL
        `).bind(primaryId).first();

        const secondary = await db.prepare(`
            SELECT *
            FROM clients
            WHERE id = ?
              AND archived_at IS NULL
              AND merged_into_client_id IS NULL
        `).bind(secondaryId).first();

        if (!primary || !secondary) {
            return json({
                success: false,
                error: "One or both clients are inactive"
            }, 409);
        }

        const mergeToken = crypto.randomUUID();

        const auditDetails = JSON.stringify({
            merge_token: mergeToken,
            candidate_id: duplicateId,
            primary_client_id: primaryId,
            archived_client_id: secondaryId
        });

        const guard = `
            EXISTS (
                SELECT 1
                FROM admin_audit_log
                WHERE action = 'clients.merge'
                  AND details = ?
            )
        `;

        const statements = [

            db.prepare(`
                INSERT INTO admin_audit_log (
                    user_id,
                    action,
                    entity_type,
                    entity_id,
                    result,
                    details
                )
                SELECT
                    ?,
                    'clients.merge',
                    'client',
                    ?,
                    'success',
                    ?
                WHERE EXISTS (
                    SELECT 1
                    FROM client_duplicate_candidates
                    WHERE id = ?
                      AND status = 'pending'
                )
                AND (
                    SELECT COUNT(*)
                    FROM clients
                    WHERE id IN (?, ?)
                      AND archived_at IS NULL
                      AND merged_into_client_id IS NULL
                ) = 2
            `).bind(
                session.user_id,
                String(primaryId),
                auditDetails,
                duplicateId,
                primaryId,
                secondaryId
            ),

            db.prepare(`
                UPDATE clients
                SET
                    email = COALESCE(
                        NULLIF(TRIM(email), ''),
                        (SELECT email FROM clients WHERE id = ?)
                    ),
                    country = COALESCE(
                        NULLIF(TRIM(country), ''),
                        (SELECT country FROM clients WHERE id = ?)
                    ),
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                  AND ${guard}
            `).bind(
                secondaryId,
                secondaryId,
                primaryId,
                auditDetails
            ),

            db.prepare(`
                UPDATE bookings
                SET client_id = ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE client_id = ?
                  AND ${guard}
            `).bind(
                primaryId,
                secondaryId,
                auditDetails
            ),

            db.prepare(`
                UPDATE clients
                SET merged_into_client_id = ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE merged_into_client_id = ?
                  AND ${guard}
            `).bind(
                primaryId,
                secondaryId,
                auditDetails
            ),

            db.prepare(`
                UPDATE clients
                SET
                    merged_into_client_id = ?,
                    archived_at = CURRENT_TIMESTAMP,
                    archived_by = ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                  AND ${guard}
            `).bind(
                primaryId,
                session.user_id,
                secondaryId,
                auditDetails
            ),

            db.prepare(`
                UPDATE client_duplicate_candidates
                SET status = 'merged',
                    reviewed_at = CURRENT_TIMESTAMP
                WHERE id = ?
                  AND status = 'pending'
                  AND ${guard}
            `).bind(
                duplicateId,
                auditDetails
            ),

            db.prepare(`
                INSERT INTO client_duplicate_candidates (
                    client_id,
                    matched_client_id,
                    match_reason,
                    status
                )
                SELECT
                    MIN(?, other_id),
                    MAX(?, other_id),
                    match_reason,
                    'pending'
                FROM (
                    SELECT
                        CASE
                            WHEN client_id = ?
                            THEN matched_client_id
                            ELSE client_id
                        END AS other_id,
                        match_reason
                    FROM client_duplicate_candidates
                    WHERE status = 'pending'
                      AND (
                          client_id = ?
                          OR matched_client_id = ?
                      )
                )
                WHERE other_id NOT IN (?, ?)
                  AND EXISTS (
                      SELECT 1 FROM clients c
                      WHERE c.id = other_id
                        AND c.archived_at IS NULL
                        AND c.merged_into_client_id IS NULL
                  )
                  AND NOT EXISTS (
                      SELECT 1
                      FROM client_duplicate_candidates d
                      WHERE
                        (d.client_id = ?
                         AND d.matched_client_id = other_id)
                        OR
                        (d.matched_client_id = ?
                         AND d.client_id = other_id)
                  )
                  AND ${guard}
                ON CONFLICT(client_id, matched_client_id)
                DO NOTHING
            `).bind(
                primaryId,
                primaryId,
                secondaryId,
                secondaryId,
                secondaryId,
                primaryId,
                secondaryId,
                primaryId,
                primaryId,
                auditDetails
            ),

            db.prepare(`
                UPDATE client_duplicate_candidates
                SET status = 'dismissed',
                    reviewed_at = CURRENT_TIMESTAMP
                WHERE status = 'pending'
                  AND (
                      client_id = ?
                      OR matched_client_id = ?
                  )
                  AND ${guard}
            `).bind(
                secondaryId,
                secondaryId,
                auditDetails
            )
        ];

        const results = await db.batch(statements);

        if (results[0].meta.changes !== 1) {
            return json({
                success: false,
                error: "Client or candidate status has changed"
            }, 409);
        }

        return json({
            success: true,
            id: duplicateId,
            status: "merged",
            primary_client_id: primaryId,
            archived_client_id: secondaryId,
            moved_bookings: results[2].meta.changes,
            message: "Clients merged successfully"
        });

    } catch (error) {
        console.error("Client duplicates PATCH error", error);

        return json({
            success: false,
            error: "Internal server error"
        }, 500);
    }
}
