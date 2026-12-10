import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createDb, expectDenied } from "./db-harness";

const service = { role: "service_role" } as const;
let db: PGlite;

beforeAll(async () => {
  db = await createDb();
});

type Row = { allowed: boolean; hits: number; retry_after_seconds: number };
const consume = (key: string, windowSeconds: number, max: number, now = "2027-01-01T00:00:10Z") =>
  as<Row>(db, service, "select * from consume_rate_limit_window($1, $2, $3, $4::timestamptz)", [key, windowSeconds, max, now]);

describe("consume_rate_limit_window (shared Postgres limiter)", () => {
  it("allows up to the maximum, then denies and keeps counting", async () => {
    const out: boolean[] = [];
    for (let i = 0; i < 5; i++) out.push((await consume("admin:modify:user:a", 60, 3))[0].allowed);
    expect(out).toEqual([true, true, true, false, false]);
    expect((await consume("admin:modify:user:a", 60, 3))[0].hits).toBe(6);
  });

  it("reports the seconds left in the window", async () => {
    const r = (await consume("k-retry", 60, 1, "2027-01-01T00:00:10Z"))[0];
    expect(r.retry_after_seconds).toBe(50);
  });

  it("resets in the next window and isolates keys", async () => {
    await consume("k-reset", 60, 1, "2027-01-01T00:00:10Z");
    expect((await consume("k-reset", 60, 1, "2027-01-01T00:00:20Z"))[0].allowed).toBe(false);
    expect((await consume("k-other", 60, 1, "2027-01-01T00:00:20Z"))[0].allowed).toBe(true);
    expect((await consume("k-reset", 60, 1, "2027-01-01T00:01:00Z"))[0].allowed).toBe(true);
  });

  it("is atomic for concurrent calls", async () => {
    const results = await Promise.all(Array.from({ length: 12 }, () => consume("k-concurrent", 60, 5)));
    expect(results.filter((r) => r[0].allowed)).toHaveLength(5);
    expect(new Set(results.map((r) => r[0].hits)).size).toBe(12);
  });

  it("rejects invalid arguments and cannot be called by clients", async () => {
    await expect(consume("k", 0, 1)).rejects.toThrow(/invalid rate limit/);
    await expect(consume("k", 60, 0)).rejects.toThrow(/invalid rate limit/);
    await expectDenied(as(db, { role: "authenticated", userId: "00000000-0000-0000-0000-000000000001" }, "select * from consume_rate_limit_window('k', 60, 1)"));
    await expectDenied(as(db, { role: "anon" }, "select * from consume_rate_limit_window('k', 60, 1)"));
  });
});
