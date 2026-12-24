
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
        error: "Access denied"
      }, 403);
    }

    const url = new URL(request.url);
    const rawId = url.searchParams.get("id");

    const clientId = Number(rawId);

    if (
      !rawId ||
      !/^[1-9]\d*$/.test(rawId) ||
      !Number.isSafeInteger(clientId)
    ) {
      return json({
        success: false,
        error: "Invalid client ID"
      }, 400);
    }

    const client = await env.DB.prepare(`
      SELECT
        id AS client_id,
        full_name,
        phone,
        email,
        country,
        certification_level,
        preferred_language,
        notes,
        created_at,
        updated_at
      FROM clients
      WHERE id = ?
    `).bind(clientId).first();

    if (!client) {
      return json({
        success: false,
        error: "Client not found"
      }, 404);
    }

    const bookingsAllowed = await hasPermission(
      env,
      session.user_id,
      "bookings.view"
    );

    let bookings = [];
    let statistics = null;

    if (bookingsAllowed) {
      const result = await env.DB.prepare(`
        SELECT
          b.id AS booking_id,
          b.hotel,
          b.arrival_date,
          b.departure_date,
          b.dive_date,
          b.participants,
          b.currency,
          b.status,
          b.created_at,

          (
            SELECT GROUP_CONCAT(
              i.service_name, ', '
            )
            FROM booking_items i
            WHERE i.booking_id = b.id
          ) AS services,

          COALESCE((
            SELECT SUM(i.discount_cents)
            FROM booking_items i
            WHERE i.booking_id = b.id
          ), 0) AS discount_cents,

          COALESCE((
            SELECT SUM(i.total_cents)
            FROM booking_items i
            WHERE i.booking_id = b.id
          ), 0) AS total_cents

        FROM bookings b
        WHERE b.client_id = ?
        ORDER BY b.id DESC
        LIMIT 100
      `).bind(clientId).all();

      bookings = result.results;

      statistics = await env.DB.prepare(`
        SELECT
          COUNT(*) AS total_bookings,

          COUNT(CASE
            WHEN status = 'completed' THEN 1
          END) AS completed_bookings,

          COUNT(CASE
            WHEN status = 'pending' THEN 1
          END) AS pending_bookings,

          COUNT(CASE
            WHEN status = 'confirmed' THEN 1
          END) AS confirmed_bookings,

          COUNT(CASE
            WHEN status = 'cancelled' THEN 1
          END) AS cancelled_bookings

        FROM bookings
        WHERE client_id = ?
      `).bind(clientId).first();
    }

    return json({
      success: true,
      client,
      bookings_access: bookingsAllowed,
      statistics,
      bookings,
      bookings_limit: 100
    });

  } catch {
    return json({
      success: false,
      error: "Client service unavailable"
    }, 500);
  }
}
