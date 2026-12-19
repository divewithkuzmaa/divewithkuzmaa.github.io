import {
    json
} from "../../_lib/auth.js";

export async function onRequest(context) {
    const { request } = context;
    const url = new URL(request.url);

    if (
        url.pathname === "/api/admin/login" &&
        request.method === "POST"
    ) {
        return context.next();
    }

    return json({
        success: false,
        error: "Access denied"
    }, 403);
}
