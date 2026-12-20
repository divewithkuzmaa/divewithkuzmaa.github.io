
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

    const allowed = await hasPermission(
      env,
      session.user_id,
      "bookings.manage"
    );

    if (!allowed) {
      return json({
        success: false,
        error: "Access denied"
      }, 403);
    }

    const origin = request.headers.get("Origin");

    if (origin !== new URL(request.url).origin) {
      return json({
        success: false,
        error: "Invalid origin"
      }, 403);
    }

    const contentType =
      request.headers.get("Content-Type") || "";

    if (
      contentType.split(";")[0].trim().toLowerCase()
      !== "application/json"
    ) {
      return json({
        success: false,
        error: "Invalid content type"
      }, 415);
    }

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
        error: "Invalid JSON"
      }, 400);
    }

    if (!body || typeof body !== "object") {
      return json({
        success: false,
        error: "Invalid request"
      }, 400);
    }

    const bookingId = body.booking_id;
    const newStatus = body.status;

    if (
      !Number.isSafeInteger(bookingId) ||
      bookingId < 1
    ) {
      return json({
        success: false,
        error: "Invalid booking ID"
      }, 400);
    }

    const allowedStatuses = [
      "confirmed",
      "cancelled",
      "completed"
    ];

    if (!allowedStatuses.includes(newStatus)) {
      return json({
        success: false,
        error: "Invalid status"
      }, 400);
    }

    const booking = await env.DB.prepare(`
      SELECT id, status
      FROM bookings
      WHERE id = ?
    `).bind(bookingId).first();

    if (!booking) {
      return json({
        success: false,
        error: "Booking not found"
      }, 404);
    }

    const transitions = {
      pending: ["confirmed", "cancelled"],
      confirmed: ["completed", "cancelled"],
      completed: [],
      cancelled: [],
      rejected: []
    };

    const available =
      transitions[booking.status] || [];

    if (!available.includes(newStatus)) {
      return json({
        success: false,
        error: "Invalid status transition"
      }, 409);
    }

    const result = await env.DB.prepare(`
      UPDATE bookings
      SET
        status = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND status = ?
    `).bind(
      newStatus,
      bookingId,
      booking.status
    ).run();

    if (result.meta.changes !== 1) {
      return json({
        success: false,
        error: "Booking was changed. Refresh the page."
      }, 409);
    }

    return json({
      success: true,
      booking_id: bookingId,
      previous_status: booking.status,
      status: newStatus
    });

  } catch {
    return json({
      success: false,
      error: "Booking update unavailable"
    }, 500);
  }
}
