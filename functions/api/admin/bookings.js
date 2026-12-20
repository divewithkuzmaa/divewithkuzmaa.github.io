import {
  json,
  getSession,
  hasPermission
} from "../../_lib/auth.js";

function isValidDate(value) {

  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return false;
  }

  const date = new Date(value + "T00:00:00Z");

  return (
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
  );
}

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
        b.updated_at,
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

    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body)
    ) {
      return json({
        success: false,
        error: "Invalid request"
      }, 400);
    }

    const bookingId = body.booking_id;

    if (
      !Number.isSafeInteger(bookingId) ||
      bookingId < 1
    ) {
      return json({
        success: false,
        error: "Invalid booking ID"
      }, 400);
    }

    const changeStatus =
      Object.prototype.hasOwnProperty.call(
        body, "status"
      );

    const changeDate =
      Object.prototype.hasOwnProperty.call(
        body, "dive_date"
      );

    if (changeStatus === changeDate) {
      return json({
        success: false,
        error: "Specify exactly one change"
      }, 400);
    }

    const booking = await env.DB.prepare(`
      SELECT
        id,
        status,
        arrival_date,
        departure_date,
        dive_date
      FROM bookings
      WHERE id = ?
    `).bind(bookingId).first();

    if (!booking) {
      return json({
        success: false,
        error: "Booking not found"
      }, 404);
    }

    // CHANGE DIVE DATE

    if (changeDate) {

      const newDate = body.dive_date;

      if (!isValidDate(newDate)) {
        return json({
          success: false,
          error: "Invalid dive date"
        }, 400);
      }

      if (
        !["pending", "confirmed"].includes(
          booking.status
        )
      ) {
        return json({
          success: false,
          error: "Date change not allowed"
        }, 409);
      }

      if (
        newDate < booking.arrival_date ||
        newDate > booking.departure_date
      ) {
        return json({
          success: false,
          error: "Dive date outside travel period"
        }, 400);
      }

      const result = await env.DB.prepare(`
        UPDATE bookings
        SET
          dive_date = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
          AND status = ?
          AND dive_date IS ?
          AND arrival_date = ?
          AND departure_date = ?
      `).bind(
        newDate,
        bookingId,
        booking.status,
        booking.dive_date,
        booking.arrival_date,
        booking.departure_date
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
        previous_dive_date: booking.dive_date,
        dive_date: newDate,
        status: booking.status
      });

    }

    // CHANGE BOOKING STATUS

    const newStatus = body.status;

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
        AND dive_date IS ?
    `).bind(
      newStatus,
      bookingId,
      booking.status,
      booking.dive_date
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

