import { json, getSession } from "../../_lib/auth.js";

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

        return json({
            success: true,
            user: {
                id: session.user_id,
                email: session.email
            }
        });

    } catch {
        return json({
            success: false,
            error: "Session verification failed"
        }, 503);
    }
}
