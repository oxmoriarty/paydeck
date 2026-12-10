/**
 * Safety guard for the real PostgreSQL suite. The suite drops and recreates schemas, so it only runs
 * against a localhost server and a database whose name contains "test". Anything else is refused.
 */
export function assertSafeTestUrl(raw: string | undefined): URL {
  if (!raw) throw new Error("PG_TEST_URL is not set");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("PG_TEST_URL is not a valid URL");
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new Error("PG_TEST_URL must be a postgres:// URL");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) {
    throw new Error(`refusing to run: PG_TEST_URL host must be localhost, got ${host || "(empty)"}`);
  }
  const db = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!db || !/test/i.test(db)) {
    throw new Error("refusing to run: the PG_TEST_URL database name must contain 'test'");
  }
  return url;
}
