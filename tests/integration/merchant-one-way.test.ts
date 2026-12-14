import { describe, expect, it } from "vitest";
import { as, createDb } from "./db-harness";
import { IDS, seedUsers } from "./payments-harness";
import { PAYER, RECIPIENT } from "../fixtures/solana";

const svc = { role: "service_role" } as const;

describe("merchant account type is one way (database)", () => {
  it("blocks merchant to personal and still allows personal to merchant and other profile updates", async () => {
    const db = await createDb();
    await seedUsers(db, { payer: PAYER, recipient: RECIPIENT });
    const type = async (id: string) => (await as<{ t: string }>(db, svc, "select account_type t from profiles where id = $1", [id]))[0].t;
    const start = await type(IDS.payer);
    expect(start).toBe("personal");

    await as(db, svc, "update profiles set account_type = 'merchant' where id = $1", [IDS.payer]);
    expect(await type(IDS.payer)).toBe("merchant");

    await expect(as(db, svc, "update profiles set account_type = 'personal' where id = $1", [IDS.payer])).rejects.toThrow(/cannot be changed back/);
    expect(await type(IDS.payer)).toBe("merchant");

    // Writing the same value and changing other columns still work.
    await as(db, svc, "update profiles set account_type = 'merchant' where id = $1", [IDS.payer]);
    await as(db, svc, "update profiles set preferred_currency = 'EUR' where id = $1", [IDS.payer]);
    await db.close();
  });

  it("is idempotent: applying the migration again changes nothing", async () => {
    const db = await createDb();
    await db.exec((await import("node:fs")).readFileSync(new URL("../../supabase/migrations/20261231030000_merchant_one_way.sql", import.meta.url), "utf8"));
    const n = await db.query<{ n: number }>("select count(*)::int n from pg_trigger where tgname = 'profiles_account_type_one_way'");
    expect(n.rows[0].n).toBe(1);
    await db.close();
  });
});
