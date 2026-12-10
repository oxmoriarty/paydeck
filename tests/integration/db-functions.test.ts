import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createDb } from "./db-harness";

const service = { role: "service_role" } as const;
let db: PGlite;

beforeAll(async () => {
  db = await createDb();
});

async function insertChallenge(expiresSql: string, nonceHash: string) {
  const rows = await as<{ id: string }>(
    db,
    service,
    `insert into wallet_challenges (wallet_address, nonce_hash, domain, purpose, expires_at)
     values ('Wallet1', $1, 'paydeck.example', 'login', ${expiresSql}) returning id`,
    [nonceHash],
  );
  return rows[0].id;
}

describe("consume_wallet_challenge", () => {
  it("consumes once and rejects replay", async () => {
    const id = await insertChallenge("now() + interval '5 minutes'", "h1");
    const first = await as<{ id: string | null }>(db, service, "select * from consume_wallet_challenge($1,$2,$3,$4)", [id, "h1", "Wallet1", "login"]);
    expect(first[0].id).toBe(id);
    const second = await as<{ id: string | null }>(db, service, "select * from consume_wallet_challenge($1,$2,$3,$4)", [id, "h1", "Wallet1", "login"]);
    expect(second[0].id).toBeNull();
  });
  it("rejects an expired challenge", async () => {
    const id = await insertChallenge("now() - interval '1 minute'", "h2");
    const res = await as<{ id: string | null }>(db, service, "select * from consume_wallet_challenge($1,$2,$3,$4)", [id, "h2", "Wallet1", "login"]);
    expect(res[0].id).toBeNull();
  });
  it("rejects wrong nonce hash, wallet or purpose", async () => {
    const id = await insertChallenge("now() + interval '5 minutes'", "h3");
    for (const args of [["bad", "Wallet1", "login"], ["h3", "Other", "login"], ["h3", "Wallet1", "signup"]]) {
      const res = await as<{ id: string | null }>(db, service, "select * from consume_wallet_challenge($1,$2,$3,$4)", [id, ...args]);
      expect(res[0].id).toBeNull();
    }
  });
  it("lets only one of many concurrent consumers win", async () => {
    const id = await insertChallenge("now() + interval '5 minutes'", "h4");
    const results = await Promise.all(
      Array.from({ length: 5 }, () => as<{ id: string | null }>(db, service, "select * from consume_wallet_challenge($1,$2,$3,$4)", [id, "h4", "Wallet1", "login"])),
    );
    expect(results.filter((r) => r[0].id !== null)).toHaveLength(1);
  });
});

describe("consume_rate_limit", () => {
  it("allows up to the maximum then blocks", async () => {
    const out: boolean[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await as<{ consume_rate_limit: boolean }>(db, service, "select consume_rate_limit('k1', 3600, 3)");
      out.push(r[0].consume_rate_limit);
    }
    expect(out).toEqual([true, true, true, false]);
  });
  it("tracks keys independently", async () => {
    const r = await as<{ consume_rate_limit: boolean }>(db, service, "select consume_rate_limit('k2', 3600, 1)");
    expect(r[0].consume_rate_limit).toBe(true);
  });
});
