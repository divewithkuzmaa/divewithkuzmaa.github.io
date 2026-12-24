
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

    const canView = await hasPermission(
      env,
      session.user_id,
      "clients.view"
    );

    const canExport = await hasPermission(
      env,
      session.user_id,
      "reports.export"
    );

    if (!canView || !canExport) {
      return json({
        success: false,
        error: "Access denied"
      }, 403);
    }

    const url = new URL(request.url);

    const search = (url.searchParams.get("search") || "").trim();
    const country = (url.searchParams.get("country") || "").trim();
    const language = (url.searchParams.get("language") || "").trim();
    const qualification = (url.searchParams.get("qualification") || "").trim();
    const sort = url.searchParams.get("sort") || "desc";

    if (
      search.length > 200 ||
      country.length > 100 ||
      qualification.length > 100 ||
      (language && !["uk", "en", "ar", "ru"].includes(language)) ||
      !["asc", "desc"].includes(sort)
    ) {
      return json({
        success: false,
        error: "Invalid export filters"
      }, 400);
    }

    const conditions = [];
    const values = [];

    if (search) {
      conditions.push(`
        (
          instr(lower(c.full_name), lower(?)) > 0
          OR instr(c.phone, ?) > 0
          OR instr(lower(COALESCE(c.email, '')), lower(?)) > 0
          OR CAST(c.id AS TEXT) = ?
        )
      `);

      values.push(search, search, search, search);
    }

    if (country) {
      conditions.push("c.country = ?");
      values.push(country);
    }

    if (language) {
      conditions.push("c.preferred_language = ?");
      values.push(language);
    }

    if (qualification) {
      conditions.push("c.certification_level = ?");
      values.push(qualification);
    }

    const where = conditions.length
      ? "WHERE " + conditions.join(" AND ")
      : "";

    const order = sort === "asc" ? "ASC" : "DESC";

    const query = `
      SELECT
        c.id AS client_id,
        c.full_name,
        c.phone,
        c.email,
        c.country,
        c.certification_level,
        c.preferred_language,
        c.notes,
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
      ${where}
      ORDER BY c.id ${order}
    `;

    const statement = env.DB.prepare(query);

    const { results } = values.length
      ? await statement.bind(...values).all()
      : await statement.all();

    return json({
      success: true,
      exported_at: new Date().toISOString(),
      count: results.length,
      clients: results
    });

  } catch {
    return json({
      success: false,
      error: "Clients export unavailable"
    }, 500);
  }
}
