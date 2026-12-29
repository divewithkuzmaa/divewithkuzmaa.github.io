
import {
  json,
  getSession,
  hasPermission
} from "../../_lib/auth.js";

const CLIENT_FIELDS = `
  id AS client_id,
  full_name,
  phone,
  email,
  country,
  certification_level,
  preferred_language,
  notes,
  created_at,
  updated_at,
  merged_into_client_id,
  archived_at,
  archived_by
`;

async function getClient(env, clientId) {
  const client = await env.DB.prepare(`
    SELECT ${CLIENT_FIELDS}
    FROM clients
    WHERE id = ?
  `).bind(clientId).first();

  if (!client) {
    return null;
  }

  return {
    ...client,
    is_archived:
      client.archived_at !== null ||
      client.merged_into_client_id !== null
  };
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

    const client = await getClient(env, clientId);

    if (!client) {
      return json({
        success: false,
        error: "Client not found"
      }, 404);
    }

    const manageAllowed = await hasPermission(
      env,
      session.user_id,
      "clients.manage"
    );

    const bookingsAllowed = await hasPermission(
      env,
      session.user_id,
      "bookings.view"
    );

    let mergedIntoClient = null;

    if (client.merged_into_client_id !== null) {
      mergedIntoClient = await env.DB.prepare(`
        SELECT
          id AS client_id,
          full_name,
          archived_at,
          merged_into_client_id
        FROM clients
        WHERE id = ?
      `).bind(
        client.merged_into_client_id
      ).first();
    }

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
      merged_into_client: mergedIntoClient,
      manage_access:
        manageAllowed && !client.is_archived,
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

    const viewAllowed = await hasPermission(
      env,
      session.user_id,
      "clients.view"
    );

    const manageAllowed = await hasPermission(
      env,
      session.user_id,
      "clients.manage"
    );

    if (!viewAllowed || !manageAllowed) {
      return json({
        success: false,
        error: "Access denied"
      }, 403);
    }

    const url = new URL(request.url);
    const origin = request.headers.get("Origin");

    if (origin !== url.origin) {
      return json({
        success: false,
        error: "Invalid request origin"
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
        error: "Unsupported content type"
      }, 415);
    }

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

    const existingClient = await getClient(
      env,
      clientId
    );

    if (!existingClient) {
      return json({
        success: false,
        error: "Client not found"
      }, 404);
    }

    if (existingClient.is_archived) {
      return json({
        success: false,
        error: "Archived client cannot be edited",
        merged_into_client_id:
          existingClient.merged_into_client_id
      }, 409);
    }

    const maxBytes = 16384;
    const reader = request.body?.getReader();

    if (!reader) {
      return json({
        success: false,
        error: "Request body is required"
      }, 400);
    }

    const decoder = new TextDecoder();
    let rawBody = "";
    let receivedBytes = 0;

    while (true) {
      const { done, value } = await reader.read();

      if (done) break;

      receivedBytes += value.byteLength;

      if (receivedBytes > maxBytes) {
        await reader.cancel();

        return json({
          success: false,
          error: "Request is too large"
        }, 413);
      }

      rawBody += decoder.decode(
        value,
        { stream: true }
      );
    }

    rawBody += decoder.decode();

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
        error: "Invalid request data"
      }, 400);
    }

    const fields = {
      full_name: {
        max: 150,
        required: true
      },
      phone: {
        max: 40,
        required: true
      },
      email: {
        max: 254,
        required: false
      },
      country: {
        max: 100,
        required: false
      },
      certification_level: {
        max: 100,
        required: false
      },
      preferred_language: {
        max: 2,
        required: true
      },
      notes: {
        max: 3000,
        required: false
      }
    };

    const keys = Object.keys(body);

    if (keys.length === 0) {
      return json({
        success: false,
        error: "No fields to update"
      }, 400);
    }

    const updates = [];
    const values = [];

    for (const key of keys) {

      if (!Object.hasOwn(fields, key)) {
        return json({
          success: false,
          error: "Field cannot be updated"
        }, 400);
      }

      const rule = fields[key];
      let value = body[key];

      if (value === null && !rule.required) {
        updates.push(`${key} = ?`);
        values.push(null);
        continue;
      }

      if (typeof value !== "string") {
        return json({
          success: false,
          error: "Invalid field: " + key
        }, 400);
      }

      value = value.trim();

      if (rule.required && !value) {
        return json({
          success: false,
          error: "Required field: " + key
        }, 400);
      }

      if (value.length > rule.max) {
        return json({
          success: false,
          error: "Field is too long: " + key
        }, 400);
      }

      if (key === "phone") {
        const digits = value.replace(/\D/g, "");

        if (
          !/^\+?[\d\s().-]+$/.test(value) ||
          digits.length < 5 ||
          digits.length > 15
        ) {
          return json({
            success: false,
            error: "Invalid phone number"
          }, 400);
        }
      }

      if (key === "email" && value) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
          return json({
            success: false,
            error: "Invalid email address"
          }, 400);
        }
      }

      if (key === "preferred_language") {
        if (!["uk", "en", "ar", "ru"].includes(value)) {
          return json({
            success: false,
            error: "Invalid preferred language"
          }, 400);
        }
      }

      if (!value && !rule.required) {
        value = null;
      }

      updates.push(`${key} = ?`);
      values.push(value);
    }

    const result = await env.DB.prepare(`
      UPDATE clients
      SET
        ${updates.join(", ")},
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND archived_at IS NULL
        AND merged_into_client_id IS NULL
    `).bind(
      ...values,
      clientId
    ).run();

    if (!result.meta.changes) {
      const currentClient = await getClient(
        env,
        clientId
      );

      if (!currentClient) {
        return json({
          success: false,
          error: "Client not found"
        }, 404);
      }

      if (currentClient.is_archived) {
        return json({
          success: false,
          error: "Archived client cannot be edited",
          merged_into_client_id:
            currentClient.merged_into_client_id
        }, 409);
      }

      return json({
        success: false,
        error: "Client update conflict"
      }, 409);
    }

    const client = await getClient(
      env,
      clientId
    );

    return json({
      success: true,
      message: "Client updated successfully",
      client
    });

  } catch {
    return json({
      success: false,
      error: "Client update unavailable"
    }, 500);
  }
}
