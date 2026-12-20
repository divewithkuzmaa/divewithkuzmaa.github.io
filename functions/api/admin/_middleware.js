import { json, getSession } from "../../_lib/auth.js";

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  if (
    url.pathname === "/api/admin/login" &&
    request.method === "POST"
  ) {
    return context.next();
  }

  try {
    const session = await getSession(request, env);

    if (!session) {
      return json({
        success: false,
        error: "Unauthorized"
      }, 401);
    }

    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      if (request.headers.get("Origin") !== url.origin) {
        return json({
          success: false,
          error: "Access denied"
        }, 403);
      }
    }

    context.data.session = session;

    return await context.next();

  } catch {
    return json({
      success: false,
      error: "Service unavailable"
    }, 503);
  }
}
