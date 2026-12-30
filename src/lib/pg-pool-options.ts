import type { PoolConfig } from "pg";

// Keep explicit cleartext only for isolated development/test loopback DBs.
// In every deployed/nonlocal pool override weaker sslmode options; pg parses
// connectionString last, so setting rejectUnauthorized alone is insufficient.
export function strictPgPoolOptions(databaseURL: string | undefined): PoolConfig {
  if (!databaseURL) throw new Error("Database URL required");
  let url: URL;
  try {
    url = new URL(databaseURL);
    if (!["postgres:", "postgresql:"].includes(url.protocol)) throw new Error();
  } catch {
    throw new Error("Invalid Postgres database URL");
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]", "::1"].includes(url.hostname);
  const localDev = loopback && !url.searchParams.has("host") && process.env.NODE_ENV !== "production";
  url.searchParams.delete("ssl");
  if (localDev) {
    url.searchParams.set("sslmode", "disable");
    return { connectionString: url.toString(), ssl: false };
  }
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    throw new Error("Refusing database connection with process TLS verification disabled");
  }
  // Preserve provider CA/client certificate settings, but mandate server
  // certificate AND hostname checks even if the original DSN was weaker.
  url.searchParams.set("sslmode", "verify-full");
  return { connectionString: url.toString(), ssl: { rejectUnauthorized: true } };
}
