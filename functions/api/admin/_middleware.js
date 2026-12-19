export async function onRequest(context) {
    return new Response(
        JSON.stringify({
            success: false,
            error: "Access denied"
        }),
        {
            status: 403,
            headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff"
            }
        }
    );
}
