import { json, getSession, hasPermission } from "../../_lib/auth.js";

function isValidDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export async function onRequestGet({ request, env }) {
  try {
    const session = await getSession(request, env);
    if (!session) return json({ success: false, error: "Unauthorized" }, 401);
    if (!await hasPermission(env, session.user_id, "bookings.view")) {
      return json({ success: false, error: "Access denied" }, 403);
    }
    const { results } = await env.DB.prepare(`
      SELECT b.id AS booking_id, c.full_name, c.phone, c.email,
        b.hotel, b.arrival_date, b.departure_date, b.dive_date,
        b.participants, b.currency, b.status, b.created_at, b.updated_at,
        b.equipment_rental, b.comments,
        (SELECT GROUP_CONCAT(i.service_name, ', ') FROM booking_items i WHERE i.booking_id = b.id) AS service_name,
        (SELECT COALESCE(SUM(i.discount_cents), 0) FROM booking_items i WHERE i.booking_id = b.id) AS discount_cents,
        (SELECT COALESCE(SUM(i.total_cents), 0) FROM booking_items i WHERE i.booking_id = b.id) AS total_cents
      FROM bookings b JOIN clients c ON c.id = b.client_id
      ORDER BY b.id DESC LIMIT 100
    `).all();
    return json({ success: true, count: results.length, bookings: results });
  } catch {
    return json({ success: false, error: "Bookings service unavailable" }, 500);
  }
}

export async function onRequestPatch({ request, env }) {
  try {
    const session = await getSession(request, env);
    if (!session) return json({ success: false, error: "Unauthorized" }, 401);
    if (!await hasPermission(env, session.user_id, "bookings.manage")) {
      return json({ success: false, error: "Access denied" }, 403);
    }
    if (request.headers.get("Origin") !== new URL(request.url).origin) {
      return json({ success: false, error: "Invalid origin" }, 403);
    }
    if ((request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase() !== "application/json") {
      return json({ success: false, error: "Invalid content type" }, 415);
    }
    const raw = await request.text();
    if (raw.length > 8192) return json({ success: false, error: "Request too large" }, 413);
    let body;
    try { body = JSON.parse(raw); } catch {
      return json({ success: false, error: "Invalid JSON" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json({ success: false, error: "Invalid request" }, 400);
    }
    const bookingId = body.booking_id;
    if (!Number.isSafeInteger(bookingId) || bookingId < 1) {
      return json({ success: false, error: "Invalid booking ID" }, 400);
    }
    const operations = ["status", "dive_date", "details"].filter(k => Object.prototype.hasOwnProperty.call(body, k));
    if (operations.length !== 1 || Object.keys(body).some(k => !["booking_id", ...operations].includes(k))) {
      return json({ success: false, error: "Specify exactly one change" }, 400);
    }
    const booking = await env.DB.prepare(`
      SELECT id, status, hotel, arrival_date, departure_date, dive_date,
        equipment_rental, comments FROM bookings WHERE id = ?
    `).bind(bookingId).first();
    if (!booking) return json({ success: false, error: "Booking not found" }, 404);
    const conflict = () => json({ success: false, error: "Booking was changed. Refresh the page." }, 409);

    if (operations[0] === "details") {
      if (!["pending", "confirmed"].includes(booking.status)) {
        return json({ success: false, error: "Editing not allowed" }, 409);
      }
      const fields = ["hotel", "arrival_date", "departure_date", "dive_date", "equipment_rental", "comments"];
      const details = body.details;
      if (!details || typeof details !== "object" || Array.isArray(details) || !Object.keys(details).length || Object.keys(details).some(k => !fields.includes(k))) {
        return json({ success: false, error: "Invalid details" }, 400);
      }
      const next = { ...booking, ...details };
      if (typeof next.hotel !== "string" || !next.hotel.trim() || next.hotel.length > 250) {
        return json({ success: false, error: "Invalid hotel" }, 400);
      }
      if (!isValidDate(next.arrival_date) || !isValidDate(next.departure_date) || next.departure_date < next.arrival_date || (next.dive_date !== null && (!isValidDate(next.dive_date) || next.dive_date < next.arrival_date || next.dive_date > next.departure_date))) {
        return json({ success: false, error: "Invalid travel or dive dates" }, 400);
      }
      if (next.equipment_rental !== null && (typeof next.equipment_rental !== "string" || next.equipment_rental.length > 100)) {
        return json({ success: false, error: "Invalid equipment rental" }, 400);
      }
      if (next.comments !== null && (typeof next.comments !== "string" || next.comments.length > 2000)) {
        return json({ success: false, error: "Invalid comments" }, 400);
      }
      const result = await env.DB.prepare(`
        UPDATE bookings SET hotel = ?, arrival_date = ?, departure_date = ?,
          dive_date = ?, equipment_rental = ?, comments = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = ? AND hotel IS ? AND arrival_date IS ?
          AND departure_date IS ? AND dive_date IS ? AND equipment_rental IS ? AND comments IS ?
      `).bind(next.hotel.trim(), next.arrival_date, next.departure_date, next.dive_date,
        next.equipment_rental, next.comments, bookingId, booking.status, booking.hotel,
        booking.arrival_date, booking.departure_date, booking.dive_date, booking.equipment_rental, booking.comments).run();
      if (result.meta.changes !== 1) return conflict();
      return json({ success: true, booking_id: bookingId, status: booking.status });
    }

    if (operations[0] === "dive_date") {
      const newDate = body.dive_date;
      if (!isValidDate(newDate)) return json({ success: false, error: "Invalid dive date" }, 400);
      if (!["pending", "confirmed"].includes(booking.status)) return json({ success: false, error: "Date change not allowed" }, 409);
      if (newDate < booking.arrival_date || newDate > booking.departure_date) return json({ success: false, error: "Dive date outside travel period" }, 400);
      const result = await env.DB.prepare(`
        UPDATE bookings SET dive_date = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = ? AND dive_date IS ? AND arrival_date = ? AND departure_date = ?
      `).bind(newDate, bookingId, booking.status, booking.dive_date, booking.arrival_date, booking.departure_date).run();
      if (result.meta.changes !== 1) return conflict();
      return json({ success: true, booking_id: bookingId, previous_dive_date: booking.dive_date, dive_date: newDate, status: booking.status });
    }

    const newStatus = body.status;
    if (!["confirmed", "cancelled", "completed"].includes(newStatus)) return json({ success: false, error: "Invalid status" }, 400);
    const transitions = { pending: ["confirmed", "cancelled"], confirmed: ["completed", "cancelled"], completed: [], cancelled: [], rejected: [] };
    if (!(transitions[booking.status] || []).includes(newStatus)) return json({ success: false, error: "Invalid status transition" }, 409);
    const result = await env.DB.prepare(`
      UPDATE bookings SET status = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = ? AND dive_date IS ?
    `).bind(newStatus, bookingId, booking.status, booking.dive_date).run();
    if (result.meta.changes !== 1) return conflict();
    return json({ success: true, booking_id: bookingId, previous_status: booking.status, status: newStatus });
  } catch {
    return json({ success: false, error: "Booking update unavailable" }, 500);
  }
}
