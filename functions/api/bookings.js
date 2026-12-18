
export async function onRequestPost(context) {
  const { request, env } = context;

  const reply = (data, status = 200) =>
    Response.json(data, {
      status,
      headers: { "Cache-Control": "no-store" }
    });

  try {
    if (env.BOOKINGS_TEST_ENABLED !== "true") {
      return reply({
        success: false,
        error: "Bookings are not open yet"
      }, 503);
    }

    const body = await request.json();

    const clean = (value, max = 200) =>
      String(value ?? "").trim().slice(0, max);

    const name = clean(body.full_name);
    const phone = clean(body.phone, 40);
    const hotel = clean(body.hotel);
    const arrival = clean(body.arrival_date);
    const departure = clean(body.departure_date);
    const diveDate = clean(body.dive_date);
    const level = clean(body.certification_level);
    const code = clean(body.service_code).toUpperCase();
    const currency = clean(body.currency).toUpperCase();
    const participants = Number(body.participants);
    const language = clean(body.language || "uk");
    const equipment = clean(body.equipment_rental);
    const comments = clean(body.comments, 2000);

    const validDate = value => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
      }
      const date = new Date(value);
      return Number.isFinite(date.getTime()) &&
        date.toISOString().slice(0, 10) === value;
    };

    if (
      !name || !phone || !hotel || !code || !level ||
      !validDate(arrival) ||
      !validDate(departure) ||
      !validDate(diveDate) ||
      departure < arrival ||
      diveDate < arrival ||
      diveDate > departure ||
      !Number.isInteger(participants) ||
      participants < 1 ||
      participants > 50 ||
      !["EUR", "USD"].includes(currency) ||
      !["uk", "en", "ar", "ru"].includes(language)
    ) {
      return reply({
        success: false,
        error: "Invalid booking data"
      }, 400);
    }

    const service = await env.DB.prepare(`
      SELECT
        s.id,
        s.name_en,
        s.discount_allowed,
        p.service_price_cents,
        p.materials_price_cents,
        p.equipment_price_cents
      FROM services s
      JOIN prices p ON p.service_id = s.id
      WHERE s.code = ?
        AND s.is_active = 1
        AND p.currency = ?
    `).bind(code, currency).first();

    if (!service) {
      return reply({
        success: false,
        error: "Service or price unavailable"
      }, 400);
    }

    const discountPercent =
      Number(service.discount_allowed) === 1 ? 10 : 0;

    const discountCents = Math.round(
      participants *
      service.service_price_cents *
      discountPercent / 100
    );

    const totalCents = participants * (
      service.service_price_cents +
      service.materials_price_cents +
      service.equipment_price_cents
    ) - discountCents;

    const results = await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO clients (
          full_name, phone,
          certification_level,
          preferred_language
        )
        VALUES (?, ?, ?, ?)
      `).bind(name, phone, level, language),

      env.DB.prepare(`
        INSERT INTO bookings (
          client_id, hotel,
          arrival_date, departure_date,
          dive_date, participants,
          currency, equipment_rental,
          status, comments
        )
        VALUES (
          last_insert_rowid(),
          ?, ?, ?, ?, ?, ?, ?,
          'pending', ?
        )
      `).bind(
        hotel, arrival, departure,
        diveDate, participants,
        currency, equipment, comments
      ),

      env.DB.prepare(`
        INSERT INTO booking_items (
          booking_id, service_id,
          service_name, quantity,
          service_price_cents,
          materials_price_cents,
          equipment_price_cents,
          discount_percent,
          discount_cents
        )
        VALUES (
          last_insert_rowid(),
          ?, ?, ?, ?, ?, ?, ?, ?
        )
      `).bind(
        service.id,
        service.name_en,
        participants,
        service.service_price_cents,
        service.materials_price_cents,
        service.equipment_price_cents,
        discountPercent,
        discountCents
      )
    ]);

    const bookingId = results[1].meta.last_row_id;

    let emailStatus = "not_configured";

    try {
      if (env.RESEND_API_KEY && env.NOTIFICATION_EMAIL) {

        const message = [
          "DiveWithKuzmaa",
          "",
          "Новая заявка №" + bookingId,
          "",
          "Клиент: " + name,
          "Телефон / WhatsApp: " + phone,
          "Отель: " + hotel,
          "Дата приезда: " + arrival,
          "Дата отъезда: " + departure,
          "Дата погружения: " + diveDate,
          "Программа: " + service.name_en,
          "Участников: " + participants,
          "Сертификация: " + level,
          "Язык: " + language,
          "Снаряжение: " + equipment,
          "Скидка: " + (discountCents / 100).toFixed(2) + " " + currency,
          "Итого: " + (totalCents / 100).toFixed(2) + " " + currency,
          "Комментарий: " + comments,
          "",
          "Статус: ожидает подтверждения"
        ].join("\n");

        const emailResponse = await fetch(
          "https://api.resend.com/emails",
          {
            method: "POST",
            headers: {
              "Authorization": "Bearer " + env.RESEND_API_KEY,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              from: "DiveWithKuzmaa <onboarding@resend.dev>",
              to: [env.NOTIFICATION_EMAIL],
              subject: "DiveWithKuzmaa — новая заявка №" + bookingId,
              text: message
            }),
            signal: AbortSignal.timeout(8000)
          }
        );

        emailStatus = emailResponse.ok
          ? "accepted"
          : "failed";

        if (!emailResponse.ok) {
          console.error(
            "Email notification failed",
            bookingId,
            emailResponse.status
          );
        }
      }
    } catch (emailError) {
      emailStatus = "failed";
      console.error(
        "Email notification error",
        bookingId,
        emailError.name
      );
    }

    return reply({
      success: true,
      booking_id: bookingId,
      status: "pending",
      currency,
      total_cents: totalCents,
      discount_cents: discountCents,
      email_status: emailStatus
    }, 201);

  } catch (error) {
    console.error("Booking error", error.name);

    return reply({
      success: false,
      error: "Booking could not be saved"
    }, 500);
  }
}
