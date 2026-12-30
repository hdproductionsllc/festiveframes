import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "pg";
import { strictPgPoolOptions } from "./pg-pool-options";

afterEach(() => vi.unstubAllEnvs());

function effectiveSSL(options: ReturnType<typeof strictPgPoolOptions>) {
  // Inspect the driver's effective options, not only our pre-parse object.
  const client = new Client(options);
  return (client as unknown as { connectionParameters: { ssl: boolean | { rejectUnauthorized?: boolean; checkServerIdentity?: unknown } } }).connectionParameters.ssl;
}
describe("Postgres pool transport verification", () => {
  it.each(["disable", "no-verify", "require", "verify-ca", "prefer"])("requires verify-full even when a nonlocal DSN asks for %s", mode => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", undefined);
    const opts = strictPgPoolOptions("postgresql://msf_test:fixture@db.fixture.invalid:5432/msf_release_test?sslmode=" + mode + "&ssl=0&uselibpqcompat=true&application_name=fixture");
    const parsed = new URL(opts.connectionString!);
    expect(parsed.searchParams.get("sslmode")).toBe("verify-full");
    expect(parsed.searchParams.has("ssl")).toBe(false);
    expect(parsed.searchParams.get("application_name")).toBe("fixture");
    expect(opts.ssl).toEqual({ rejectUnauthorized: true });
    const ssl = effectiveSSL(opts);
    expect(ssl).toBeTruthy();
    expect(typeof ssl === "object" && ssl.rejectUnauthorized).not.toBe(false);
    expect(typeof ssl === "object" && ssl.checkServerIdentity).toBeUndefined();
  });
  it("preserves a local synthetic nonproduction fixture", () => {
    vi.stubEnv("NODE_ENV", "test");
    const opts = strictPgPoolOptions("postgresql://msf_test@127.0.0.1:55438/msf_release_test_local");
    expect(opts.ssl).toBe(false);
    expect(effectiveSSL(opts)).toBe(false);
  });
  it("requires verification for the compiled production loopback fixture", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", undefined);
    const opts = strictPgPoolOptions("postgresql://msf_test@127.0.0.1:55439/msf_release_test");
    expect(new URL(opts.connectionString!).searchParams.get("sslmode")).toBe("verify-full");
    expect(effectiveSSL(opts)).toBeTruthy();
  });
  it("does not treat a host-query override as a cleartext development fixture", () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", undefined);
    const opts = strictPgPoolOptions("postgresql://msf_test@127.0.0.1:55438/msf_release_test?host=db.fixture.invalid");
    expect(new URL(opts.connectionString!).searchParams.get("sslmode")).toBe("verify-full");
    expect(effectiveSSL(opts)).toBeTruthy();
  });
  it("refuses globally disabled TLS verification on strict paths", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
    expect(() => strictPgPoolOptions("postgresql://msf_test@127.0.0.1:55439/msf_release_test")).toThrow("TLS verification disabled");
  });
  it("fails closed on missing or malformed URLs", () => {
    expect(() => strictPgPoolOptions(undefined)).toThrow("Database URL required");
    expect(() => strictPgPoolOptions("https://fixture.invalid")).toThrow("Invalid Postgres database URL");
    expect(() => strictPgPoolOptions("not a URL")).toThrow("Invalid Postgres database URL");
  });
});
