
import {
  json,
  getSession,import {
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
        error: "Access denied"
      }, 403);
    }

    const { results } = await env.DB.prepare(`
      SELECT
        c.id AS client_id,
        c.full_name,
        c.phone,
        c.email,
        c.country,
        c.certification_level,
        c.preferred_language,
        c.created_at,
        c.updated_at,

        (
          SELECT COUNT(*)
          FROM bookings b
          WHERE b.client_id = c.id
        ) AS bookings_count,

        (
          SELECT COUNT(*)
          FROM bookings b
          WHERE b.client_id = c.id
            AND b.status = 'completed'
        ) AS completed_bookings,

        (
          SELECT MAX(b.created_at)
          FROM bookings b
          WHERE b.client_id = c.id
        ) AS last_booking_at

      FROM clients c

      WHERE c.archived_at IS NULL
        AND c.merged_into_client_id IS NULL

      ORDER BY c.id DESC
      LIMIT 100
    `).all();

    return json({
      success: true,
      count: results.length,
      clients: results
    });

  } catch (error) {
    console.error("Clients GET error", error);

    return json({
      success: false,
      error: "Clients service unavailable"
    }, 500);
  }
}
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
        error: "Access denied"
      }, 403);
    }

    const { results } = await env.DB.prepare(`
      SELECT
        c.id AS client_id,
        c.full_name,
        c.phone,
        c.email,
        c.country,
        c.certification_level,
        c.preferred_language,
        c.created_at,
        c.updated_at,

        (
          SELECT COUNT(*)
          FROM bookings b
          WHERE b.client_id = c.id
        ) AS bookings_count,

        (
          SELECT COUNT(*)
          FROM bookings b
          WHERE b.client_id = c.id
            AND b.status = 'completed'
        ) AS completed_bookings,

        (
          SELECT MAX(b.created_at)
          FROM bookings b
          WHERE b.client_id = c.id
        ) AS last_booking_at

      FROM clients c
      ORDER BY c.id DESC
      LIMIT 100
    `).all();

    return json({
      success: true,
      count: results.length,
      clients: results
    });

  } catch {
    return json({
      success: false,
      error: "Clients service unavailable"
    }, 500);
  }
}
