import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PreferenceStore } from "@/lib/account/preferences";
import { FIAT } from "@/lib/market/fx";
import { as, createDb, expectDenied } from "./db-harness";
import { IDS, pgliteRpc, seedUsers } from "./payments-harness";
import { addr, PAYER, RECIPIENT } from "../fixtures/solana";

const svc = { role: "service_role" } as const;

describe("preferred currency (database)", () => {
  it("defaults to USD for new accounts and for accounts that existed before the migration", async () => {
    const db = await createDb("20261230000000_preferred_currency.sql");
    await seedUsers(db, { payer: PAYER, recipient: RECIPIENT });
    await db.exec(readFileSync(path.resolve(__dirname, "../../supabase/migrations/20261230000000_preferred_currency.sql"), "utf8"));
    const old = await as<{ c: string }>(db, svc, "select preferred_currency c from profiles where id = $1", [IDS.payer]);
    expect(old[0].c).toBe("USD");
    await db.query("insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000000d1', 'n@example.test')");
    await as(db, svc, "insert into profiles (id, username, username_normalized, account_type) values ('00000000-0000-4000-8000-0000000000d1', 'newbie', 'newbie', 'personal')");
    expect(await new PreferenceStore(pgliteRpc(db)).getCurrency("00000000-0000-4000-8000-0000000000d1")).toBe("USD");
    await db.close();
  });

  it("persists the preference and rejects anything outside the supported list", async () => {
    const db = await createDb();
    await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: addr(61) });
    const store = new PreferenceStore(pgliteRpc(db));
    expect(await store.getCurrency(IDS.payer)).toBe("USD");
    expect(await store.setCurrency(IDS.payer, "NGN")).toBe("updated");
    expect(await store.getCurrency(IDS.payer)).toBe("NGN");
    expect(await store.getCurrency(IDS.recipient)).toBe("USD");
    for (const bad of ["GBP", "usd", "", "USD; drop table profiles"]) expect(await store.setCurrency(IDS.payer, bad)).toBe("invalid_currency");
    expect(await store.getCurrency(IDS.payer)).toBe("NGN");
    expect(await store.setCurrency("00000000-0000-4000-8000-0000000000ff", "EUR")).toBe("not_found");

    // The database itself also refuses an unsupported code, bypassing the application layer.
    const direct = pgliteRpc(db);
    expect(await direct("set_preferred_currency", { p_user: IDS.payer, p_currency: "GBP" })).toEqual({ outcome: "invalid_currency" });
    await expectDenied(as(db, svc, "update profiles set preferred_currency = 'GBP' where id = $1", [IDS.payer]));
    // A signed in user cannot write the column directly or call the functions.
    await expectDenied(as(db, { role: "authenticated", userId: IDS.payer }, "update profiles set preferred_currency = 'EUR' where id = $1", [IDS.payer]));
    await expectDenied(as(db, { role: "authenticated", userId: IDS.payer }, "select public.set_preferred_currency($1, 'EUR')", [IDS.payer]));
    await db.close();
  });

  it("the SQL list matches the supported currency list in code", () => {
    const sql = readFileSync(path.resolve(__dirname, "../../supabase/migrations/20261230000000_preferred_currency.sql"), "utf8");
    const listed = [...sql.matchAll(/in \(([^)]*)\)/g)].map((m) => [...m[1].matchAll(/'([A-Z]+)'/g)].map((x) => x[1]).sort());
    expect(listed.length).toBeGreaterThanOrEqual(2);
    for (const l of listed) expect(l).toEqual([...FIAT].sort());
  });
});
