import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PreferenceStore, RECIPIENT_GETS } from "@/lib/account/preferences";
import { as, createDb, expectDenied } from "./db-harness";
import { IDS, pgliteRpc, seedUsers } from "./payments-harness";
import { addr, PAYER, RECIPIENT } from "../fixtures/solana";

const svc = { role: "service_role" } as const;
const FILE = "20261231000000_embedded_wallets.sql";
const sql = () => readFileSync(path.resolve(__dirname, "../../supabase/migrations", FILE), "utf8");

describe("recipient gets default (database)", () => {
  it("existing accounts default to send_as_is after the migration, and new accounts too", async () => {
    const db = await createDb(FILE);
    await seedUsers(db, { payer: PAYER, recipient: RECIPIENT });
    await db.exec(sql());
    const old = await as<{ v: string }>(db, svc, "select recipient_gets_default v from profiles where id = $1", [IDS.payer]);
    expect(old[0].v).toBe("send_as_is");
    await db.query("insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000000d2', 'n@example.test')");
    await as(db, svc, "insert into profiles (id, username, username_normalized, account_type) values ('00000000-0000-4000-8000-0000000000d2', 'newbie', 'newbie', 'personal')");
    expect(await new PreferenceStore(pgliteRpc(db)).getRecipientGets("00000000-0000-4000-8000-0000000000d2")).toBe("send_as_is");
    await db.close();
  });

  it("is additive and safe to run twice", async () => {
    const db = await createDb(FILE);
    await seedUsers(db, { payer: PAYER, recipient: RECIPIENT });
    await db.exec(sql());
    const store = new PreferenceStore(pgliteRpc(db));
    expect(await store.setRecipientGets(IDS.payer, "convert_usdc")).toBe("updated");
    await db.exec(sql());
    expect(await store.getRecipientGets(IDS.payer)).toBe("convert_usdc");
    expect(sql()).not.toMatch(/\bdrop\s+(table|column|function)\b/i);
    await db.close();
  });

  it("before the migration the store reports convert_usdc and unavailable instead of failing", async () => {
    const db = await createDb(FILE);
    await seedUsers(db, { payer: PAYER, recipient: RECIPIENT });
    const store = new PreferenceStore(pgliteRpc(db));
    expect(await store.getRecipientGets(IDS.payer)).toBe("convert_usdc");
    expect(await store.recipientGetsAvailable(IDS.payer)).toBe(false);
    expect(await store.setRecipientGets(IDS.payer, "convert_usdc")).toBe("unavailable");
    await db.close();
  });

  it("persists per account and rejects anything outside the list, in code and in the database", async () => {
    const db = await createDb();
    await seedUsers(db, { payer: PAYER, recipient: RECIPIENT, other: addr(61) });
    const store = new PreferenceStore(pgliteRpc(db));
    expect(await store.recipientGetsAvailable(IDS.payer)).toBe(true);
    expect(await store.setRecipientGets(IDS.payer, "convert_usdc")).toBe("updated");
    expect(await store.getRecipientGets(IDS.payer)).toBe("convert_usdc");
    expect(await store.getRecipientGets(IDS.recipient)).toBe("send_as_is");
    for (const bad of ["swap", "", "SEND_AS_IS", "send_as_is; drop table profiles"]) expect(await store.setRecipientGets(IDS.payer, bad)).toBe("invalid_value");
    expect(await store.getRecipientGets(IDS.payer)).toBe("convert_usdc");
    expect(await store.setRecipientGets("00000000-0000-4000-8000-0000000000ff", "send_as_is")).toBe("not_found");

    const direct = pgliteRpc(db);
    expect(await direct("set_recipient_gets_default", { p_user: IDS.payer, p_value: "swap" })).toEqual({ outcome: "invalid_value" });
    await expectDenied(as(db, svc, "update profiles set recipient_gets_default = 'swap' where id = $1", [IDS.payer]));
    await expectDenied(as(db, { role: "authenticated", userId: IDS.payer }, "update profiles set recipient_gets_default = 'send_as_is' where id = $1", [IDS.payer]));
    await expectDenied(as(db, { role: "authenticated", userId: IDS.payer }, "select public.set_recipient_gets_default($1, 'send_as_is')", [IDS.payer]));
    await db.close();
  });

  it("the SQL list matches the list in code", () => {
    const listed = [...sql().matchAll(/in \(([^)]*)\)/g)].map((m) => [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort());
    expect(listed.length).toBeGreaterThanOrEqual(2);
    for (const l of listed) expect(l).toEqual([...RECIPIENT_GETS].sort());
  });

  it("falls back to convert_usdc when the migration is not applied", async () => {
    const failing = new PreferenceStore((async () => {
      throw new Error("function public.get_recipient_gets_default does not exist");
    }) as never);
    expect(await failing.getRecipientGets(IDS.payer)).toBe("convert_usdc");
    expect(await failing.recipientGetsAvailable(IDS.payer)).toBe(false);
  });
});
