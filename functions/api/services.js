export async function onRequestGet(context) {
  try {
    const { env } = context;

    const { results } = await env.DB.prepare(`
      SELECT
        s.code,
        s.category,
        s.name_uk,
        s.name_en,
        s.name_ar,
        s.name_ru,
        s.description_uk,
        s.description_en,
        s.description_ar,
        s.description_ru,
        s.duration,
        s.minimum_age,
        p.currency,
        p.service_price_cents,
        p.materials_price_cents,
        p.equipment_price_cents,
        s.discount_allowed
      FROM services s
      JOIN prices p ON s.id = p.service_id
      WHERE s.is_active = 1
      ORDER BY s.sort_order
    `).all();

    return Response.json({
      success: true,
      services: results
    });

  } catch (error) {
    return Response.json({
      success: false,
      error: "Database request failed"
    }, { status: 500 });
  }
}
