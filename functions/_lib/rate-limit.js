const WINDOW_SECONDS = 900;

async function consumeAttempt(db, scope, keyHash, limit) {
  const now = Math.floor(Date.now() / 1000);

  const row = await db.prepare(`
    INSERT INTO admin_login_attempts (
      scope,
      key_hash,
      attempt_count,
      window_started_at,
      updated_at
    )
    VALUES (?, ?, 1, ?, ?)
    ON CONFLICT(scope, key_hash) DO UPDATE SET
      attempt_count = CASE
        WHEN window_started_at <= ?
        THEN 1
        ELSE attempt_count + 1
      END,
      window_started_at = CASE
        WHEN window_started_at <= ?
        THEN excluded.window_started_at
        ELSE window_started_at
      END,
      updated_at = excluded.updated_at
    RETURNING attempt_count, window_started_at
  `).bind(
    scope,
    keyHash,
    now,
    now,
    now - WINDOW_SECONDS,
    now - WINDOW_SECONDS
  ).first();

  if (!row) {
    throw new Error("Rate limit unavailable");
  }

  return {
    allowed: row.attempt_count <= limit,
    retryAfter: Math.max(
      0,
      row.window_started_at + WINDOW_SECONDS - now
    )
  };
}

export async function checkLoginRateLimit(
  db,
  ipHash,
  accountHash
) {
  const ip = await consumeAttempt(
    db, "ip", ipHash, 20
  );

  if (!ip.allowed) {
    return ip;
  }

  return consumeAttempt(
    db, "account", accountHash, 5
  );
}
