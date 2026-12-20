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
      "bookings.view"
    );

    if (!allowed) {
      return json({
        success: false,
        error: "Access denied"
      }, 403);
    }

    const { results } = await env.DB.prepare(`
      SELECT
        b.id AS booking_id,
        c.full_name,
        c.phone,
        c.email,
        b.hotel,
        b.arrival_date,
        b.departure_date,
        b.dive_date,
        b.participants,
        b.currency,
        b.status,
        b.created_at,
        (
          SELECT GROUP_CONCAT(i.service_name, ', ')
          FROM booking_items i
          WHERE i.booking_id = b.id
        ) AS service_name,
        (
          SELECT COALESCE(SUM(i.discount_cents), 0)
          FROM booking_items i
          WHERE i.booking_id = b.id
        ) AS discount_cents,
        (
          SELECT COALESCE(SUM(i.total_cents), 0)
          FROM booking_items i
          WHERE i.booking_id = b.id
        ) AS total_cents
      FROM bookings b
      JOIN clients c ON c.id = b.client_id
      ORDER BY b.id DESC
      LIMIT 100
    `).all();

    return json({
      success: true,
      count: results.length,
      bookings: results
    });

  } catch {
    return json({
      success: false,
      error: "Bookings service unavailable"
    }, 500);
  }
}
