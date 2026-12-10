/**
 * CLASS: PUBLIC HISTORICAL JUPITER. The JSON files are real finalized Jupiter v6 transactions that
 * strangers executed on Solana mainnet, saved from the public RPC (see
 * tests/fixtures/jupiter-mainnet/public-historical/manifest.json). They are NOT Paydeck payments.
 * Nobody paid a Paydeck recipient in them, so they do not prove Paydeck payment compliance. They show
 * that the parser and the verifier cope with real transaction shapes (lookup tables, inner instructions,
 * multiple credits, failures) and that real data does not slip past the verification rules.
 *
 * Where a recipient is needed, the real owner of a credited USDC account stands in. Those are parse
 * tests only. Static files, no network.
 *
 * The third class, Paydeck acceptance fixtures, lives in tests/fixtures/jupiter-mainnet/paydeck-acceptance
 * and must stay empty until a real manual mainnet acceptance run produces them.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateSettlement, minimumFor } from "@/lib/invoices/settlement";
import { deriveAta } from "@/lib/solana/ata";
import { parsedTransactionSchema, type ParsedTx } from "@/lib/solana/rpc";
import { allInstructions } from "@/lib/solana/tx-evidence";
import { analyzeFinalizedTransaction, type VerificationExpectation } from "@/lib/solana/verify-payment";
import { addr, TOKEN_PROGRAM, USDC } from "../fixtures/solana";

const ROOT = path.resolve(__dirname, "../fixtures/jupiter-mainnet");
const DIR = path.join(ROOT, "public-historical");
const JUPITER_V6 = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

interface ManifestEntry {
  file: string;
  signature: string;
  slot: number;
  failed: boolean;
  classification: string;
  observed: { feePayer: string; feeLamports: number; addressTableLookups: number; lookupTableLoadedKeys: number; innerInstructions: number };
}
const manifest = JSON.parse(fs.readFileSync(path.join(DIR, "manifest.json"), "utf8")) as { classification: string; notPaydeckEvidence: boolean; fetchedAt: string; source: string; transactions: ManifestEntry[] };
const raw = (file: string) => JSON.parse(fs.readFileSync(path.join(DIR, file), "utf8")) as unknown;
const load = (file: string): ParsedTx => parsedTransactionSchema.parse(raw(file));

type Balances = NonNullable<NonNullable<ParsedTx["meta"]>["postTokenBalances"]>;
/** Independent measurement of USDC credits by account owner, straight from the balance lists. */
function usdcCredits(tx: ParsedTx): { owner: string; account: string; programId?: string; delta: bigint; created: boolean }[] {
  const keys = tx.transaction.message.accountKeys;
  const pre: Balances = tx.meta?.preTokenBalances ?? [];
  return (tx.meta?.postTokenBalances ?? [])
    .filter((b) => b.mint === USDC)
    .map((b) => {
      const before = pre.find((p) => p.accountIndex === b.accountIndex);
      return {
        owner: b.owner ?? "",
        account: keys[b.accountIndex].pubkey,
        programId: b.programId,
        delta: BigInt(b.uiTokenAmount.amount) - BigInt(before?.uiTokenAmount.amount ?? "0"),
        created: !before,
      };
    })
    .filter((c) => c.delta > 0n);
}

/** Stand-in expectation built from the transaction itself. Parse test only, not a Paydeck payment. */
async function standIn(tx: ParsedTx, recipientWallet: string, over: Partial<VerificationExpectation> = {}): Promise<VerificationExpectation> {
  return {
    signature: tx.transaction.signatures[0],
    payerWallet: tx.transaction.message.accountKeys[0].pubkey,
    recipientWallet,
    usdcMint: USDC,
    usdcTokenProgram: TOKEN_PROGRAM,
    inputMint: "unset",
    inputAmountBaseUnits: 10n ** 30n,
    recentBlockhash: tx.transaction.message.recentBlockhash,
    ...over,
  };
}

const payerSideInput = (tx: ParsedTx) => {
  const payer = tx.transaction.message.accountKeys[0].pubkey;
  const mints = [...new Set((tx.meta?.preTokenBalances ?? []).filter((b) => b.owner === payer && b.mint !== USDC).map((b) => b.mint))];
  return mints;
};

describe("PUBLIC HISTORICAL: manifest and classes", () => {
  it("states the class, source and fetch date, and every listed file matches its recorded signature", () => {
    expect(manifest.classification).toBe("public historical Jupiter transaction");
    expect(manifest.notPaydeckEvidence).toBe(true);
    expect(manifest.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(manifest.source).toContain("api.mainnet-beta.solana.com");
    expect(manifest.transactions.length).toBeGreaterThanOrEqual(8);
    for (const e of manifest.transactions) {
      expect(e.classification).toBe("public historical Jupiter transaction");
      expect(load(e.file).transaction.signatures[0]).toBe(e.signature);
      expect(load(e.file).slot).toBe(e.slot);
    }
    const listed = new Set(manifest.transactions.map((e) => e.file));
    const onDisk = fs.readdirSync(DIR).filter((f) => f.endsWith(".json") && f !== "manifest.json");
    expect(new Set(onDisk)).toEqual(listed);
  });
  it("keeps the Paydeck acceptance class empty: no real Paydeck mainnet payment has been captured", () => {
    const files = fs.readdirSync(path.join(ROOT, "paydeck-acceptance")).filter((f) => f.endsWith(".json"));
    expect(files).toEqual([]);
  });
});

describe("PUBLIC HISTORICAL: structure parsing", () => {
  it.each(manifest.transactions.map((e) => [e.file, e] as const))("%s parses and exposes top level and inner instructions", (file, e) => {
    const tx = load(file);
    expect(tx.transaction.message.instructions?.length).toBeGreaterThan(0);
    expect(tx.meta?.innerInstructions).toBeTruthy();
    expect(allInstructions(tx)?.some((i) => i.programId === JUPITER_V6)).toBe(true);
    expect(tx.meta?.fee).toBe(e.observed.feeLamports);
    expect(tx.transaction.message.accountKeys[0].pubkey).toBe(e.observed.feePayer);
    expect(tx.transaction.message.accountKeys[0].signer).toBe(true);
  });

  it("account keys include the keys loaded from address lookup tables (the verifier needs no separate resolution step)", () => {
    for (const e of manifest.transactions.filter((m) => m.observed.addressTableLookups > 0)) {
      const rawTx = raw(e.file) as { transaction: { message: { accountKeys: { pubkey: string; source?: string; signer: boolean }[]; addressTableLookups: unknown[] } } };
      const loaded = rawTx.transaction.message.accountKeys.filter((k) => k.source === "lookupTable");
      expect(loaded.length).toBe(e.observed.lookupTableLoadedKeys);
      expect(loaded.length).toBeGreaterThan(0);
      expect(loaded.every((k) => !k.signer)).toBe(true);
      expect(load(e.file).transaction.message.accountKeys.length).toBe(rawTx.transaction.message.accountKeys.length);
    }
    // At least one transaction with lookup tables and one without.
    expect(manifest.transactions.some((m) => m.observed.addressTableLookups > 0)).toBe(true);
    expect(manifest.transactions.some((m) => m.observed.addressTableLookups === 0)).toBe(true);
  });

  it("inner instructions carry real token transfers that top level inspection alone would miss", () => {
    const tx = load("spl-input-usdc-to-payer-multihop.json");
    const top = tx.transaction.message.instructions ?? [];
    const inner = tx.meta?.innerInstructions?.flatMap((i) => i.instructions) ?? [];
    expect(top.length).toBeLessThan(inner.length);
    expect(inner.some((i) => i.programId === TOKEN_PROGRAM)).toBe(true);
  });

  it("records an associated token account instruction where the transaction creates one", () => {
    const tx = load("usdc-third-party-with-ata-creation.json");
    const ata = allInstructions(tx)?.filter((i) => i.programId === ATA_PROGRAM) ?? [];
    expect(ata.length).toBeGreaterThan(0);
    // Not a USDC account creation: the USDC credit went to an account that already existed.
    expect(usdcCredits(tx).every((c) => !c.created)).toBe(true);
  });

  it("records the success or failure flag", () => {
    for (const e of manifest.transactions) expect(load(e.file).meta?.err === null).toBe(!e.failed);
    expect(manifest.transactions.filter((e) => e.failed).length).toBeGreaterThanOrEqual(1);
  });

  it("payer SOL change equals the fee when nothing else moved in SOL (SOL change inspection)", () => {
    const tx = load("spl-input-usdc-to-payer.json");
    const m = tx.meta!;
    expect(m.preBalances[0] - m.postBalances[0]).toBe(m.fee);
    expect(m.fee).toBe(7455);
  });

  it("fees are separate from token movement: the fee payer lamport delta is not a USDC figure", () => {
    const tx = load("usdc-credited-to-two-third-parties.json");
    expect(tx.meta!.fee).toBe(185000);
    expect(tx.meta!.preBalances[0] - tx.meta!.postBalances[0]).not.toBe(tx.meta!.fee);
  });
});

describe("PUBLIC HISTORICAL: actual USDC received (balance deltas)", () => {
  it.each([
    ["spl-input-usdc-to-payer.json", [22_100_299n]],
    ["spl-input-usdc-to-payer-multihop.json", [5_027_784n]],
    ["wsol-input-usdc-out-with-alt.json", [82_440_254n]],
    ["wsol-input-usdc-out-no-alt.json", [1_095_021_617n]],
    ["usdc-third-party-with-ata-creation.json", [29_300_000n]],
    ["usdc-third-party-signer-lamports-change.json", [164_725_003n]],
    ["usdc-credited-to-three-accounts.json", [118_521n, 871_479n, 5_570_000n]],
    ["usdc-credited-to-two-third-parties.json", [10_069_648n, 136_504_552n]],
  ])("%s credits USDC to the expected accounts", (file, amounts) => {
    const credits = usdcCredits(load(file));
    expect(credits.map((c) => c.delta).sort((a, b) => Number(a - b))).toEqual([...amounts].sort((a, b) => Number(a - b)));
  });

  it("a transaction with several USDC credits cannot be read as one payment: each credit is a separate owner", () => {
    const credits = usdcCredits(load("usdc-credited-to-three-accounts.json"));
    expect(new Set(credits.map((c) => c.owner)).size).toBe(3);
  });

  it("a failed transaction credits nothing", () => {
    expect(usdcCredits(load("failed-onchain.json"))).toEqual([]);
  });
});

describe("PUBLIC HISTORICAL: verifier on real data (stand-in recipient, parse test only)", () => {
  it("measures the credited USDC of a real swap whose recipient is the signer's own associated account", async () => {
    for (const [file, amount] of [
      ["spl-input-usdc-to-payer.json", 22_100_299n],
      ["spl-input-usdc-to-payer-multihop.json", 5_027_784n],
    ] as const) {
      const tx = load(file);
      const credit = usdcCredits(tx).find((c) => c.owner === tx.transaction.message.accountKeys[0].pubkey)!;
      expect(credit.account).toBe(await deriveAta(credit.owner, TOKEN_PROGRAM, USDC));
      const [inputMint] = payerSideInput(tx);
      const r = await analyzeFinalizedTransaction(tx, await standIn(tx, credit.owner, { inputMint }));
      expect(r).toMatchObject({ kind: "verified", actualUsdcBaseUnits: amount });
      if (r.kind === "verified") {
        expect(r.evidence.recipientUsdcAccount).toBe(credit.account);
        expect(r.evidence.feeLamports).toBe(String(tx.meta!.fee));
        // The measured input is the real balance fall of the input mint, never the fee.
        expect(r.inputSpentBaseUnits).toBeGreaterThan(0n);
      }
    }
  });

  it("intended recipient: another wallet, the wrong token program and the wrong mint are all rejected on the same real transaction", async () => {
    const tx = load("spl-input-usdc-to-payer.json");
    const credit = usdcCredits(tx)[0];
    const [inputMint] = payerSideInput(tx);
    const ok = await standIn(tx, credit.owner, { inputMint });
    expect(await analyzeFinalizedTransaction(tx, { ...ok, recipientWallet: addr(70) })).toEqual({ kind: "mismatch", reason: "wrong_destination_account" });
    expect(await analyzeFinalizedTransaction(tx, { ...ok, usdcTokenProgram: TOKEN_2022 })).toEqual({ kind: "mismatch", reason: "wrong_destination_account" });
    expect(await analyzeFinalizedTransaction(tx, { ...ok, usdcMint: addr(71) })).toEqual({ kind: "mismatch", reason: "wrong_destination_account" });
  });

  it("USDC delivered to an account that is not the recipient's associated account is never accepted", async () => {
    // These real swaps paid USDC to other owners' token accounts. Nothing here is a Paydeck recipient ATA.
    for (const file of ["wsol-input-usdc-out-with-alt.json", "wsol-input-usdc-out-no-alt.json", "usdc-third-party-with-ata-creation.json", "usdc-credited-to-two-third-parties.json"]) {
      const tx = load(file);
      for (const c of usdcCredits(tx)) {
        const expectation = await standIn(tx, c.owner, { inputMint: "So11111111111111111111111111111111111111112" });
        const r = await analyzeFinalizedTransaction(tx, expectation);
        expect(r.kind).toBe("mismatch");
        expect(r.kind === "verified").toBe(false);
      }
    }
  });

  it("unrelated SOL transfers by the signer in a real multi credit transaction block acceptance", async () => {
    const tx = load("usdc-credited-to-three-accounts.json");
    const signer = tx.transaction.message.accountKeys[0].pubkey;
    const own = usdcCredits(tx).find((c) => c.owner === signer)!;
    const r = await analyzeFinalizedTransaction(tx, await standIn(tx, signer, { inputMint: USDC }));
    expect(own.delta).toBe(118_521n);
    expect(r.kind).toBe("mismatch");
  });

  it("an unexplained signer SOL debit in a real transaction is not mistaken for settlement", async () => {
    const tx = load("usdc-third-party-signer-lamports-change.json");
    const c = usdcCredits(tx)[0];
    const r = await analyzeFinalizedTransaction(tx, await standIn(tx, c.owner, { inputMint: payerSideInput(tx)[0] }));
    expect(r.kind).toBe("mismatch");
  });

  it("a failed real transaction is failed_onchain", async () => {
    const tx = load("failed-onchain.json");
    const r = await analyzeFinalizedTransaction(tx, await standIn(tx, addr(72), { inputMint: "x" }));
    expect(r).toEqual({ kind: "failed_onchain" });
  });

  it("finalized RPC data in tests is static: the stored transaction cannot be bound to another signature or blockhash", async () => {
    const tx = load("spl-input-usdc-to-payer.json");
    const credit = usdcCredits(tx)[0];
    const [inputMint] = payerSideInput(tx);
    const ok = await standIn(tx, credit.owner, { inputMint });
    expect(await analyzeFinalizedTransaction(tx, { ...ok, signature: load("failed-onchain.json").transaction.signatures[0] })).toEqual({ kind: "mismatch", reason: "signature_mismatch" });
    expect(await analyzeFinalizedTransaction(tx, { ...ok, recentBlockhash: addr(73) })).toEqual({ kind: "mismatch", reason: "blockhash_mismatch" });
    expect(await analyzeFinalizedTransaction(tx, { ...ok, payerWallet: addr(74) })).toEqual({ kind: "mismatch", reason: "payer_not_signer" });
  });

  it("incomplete metadata on real data goes to review, never to Paid", async () => {
    const base = load("spl-input-usdc-to-payer.json");
    const credit = usdcCredits(base)[0];
    const [inputMint] = payerSideInput(base);
    const ok = await standIn(base, credit.owner, { inputMint });
    const without = (patch: (tx: ParsedTx) => void) => {
      const tx = load("spl-input-usdc-to-payer.json");
      patch(tx);
      return analyzeFinalizedTransaction(tx, ok);
    };
    expect(await without((tx) => { tx.meta!.preTokenBalances = null; })).toEqual({ kind: "insufficient_evidence", reason: "missing_balances" });
    expect(await without((tx) => { delete tx.meta!.fee; })).toEqual({ kind: "insufficient_evidence", reason: "missing_fee" });
    expect(await without((tx) => { tx.meta!.innerInstructions = null; })).toEqual({ kind: "insufficient_evidence", reason: "missing_instructions" });
  });
});

describe("PUBLIC HISTORICAL: invoice association, settlement minimum and duplicate prevention (rules applied to measured real amounts)", () => {
  it("settlement minimum: the measured amount is compared with an invoice target, never with what Jupiter reported", async () => {
    const tx = load("spl-input-usdc-to-payer-multihop.json");
    const credit = usdcCredits(tx)[0];
    const r = await analyzeFinalizedTransaction(tx, await standIn(tx, credit.owner, { inputMint: payerSideInput(tx)[0] }));
    expect(r.kind).toBe("verified");
    if (r.kind !== "verified") return;
    const actual = r.actualUsdcBaseUnits;
    expect(evaluateSettlement(actual, actual, 50).outcome).toBe("paid");
    expect(evaluateSettlement(actual + 1n, actual, 0).outcome).toBe("underpaid");
    // A target well above the measured amount stays Underpaid, it is never promoted to Paid.
    expect(evaluateSettlement(actual * 2n, actual, 50).outcome).toBe("underpaid");
    expect(minimumFor(actual * 2n, 50)).toBeGreaterThan(actual);
  });

  it("invoice association is the server side recipient and blockhash binding, not anything in the transaction text", async () => {
    // The same real transaction verifies only for the recorded payer, recipient, order blockhash and signature.
    const tx = load("spl-input-usdc-to-payer.json");
    const credit = usdcCredits(tx)[0];
    const ok = await standIn(tx, credit.owner, { inputMint: payerSideInput(tx)[0] });
    expect((await analyzeFinalizedTransaction(tx, ok)).kind).toBe("verified");
    expect((await analyzeFinalizedTransaction(tx, { ...ok, recentBlockhash: addr(75) })).kind).toBe("mismatch");
    expect((await analyzeFinalizedTransaction(tx, { ...ok, recipientWallet: addr(76) })).kind).toBe("mismatch");
  });

  it("duplicate prevention: one signature identifies one transaction; the database refuses a second payment with the same signature (tests/integration/payments-db.test.ts)", () => {
    const sigs = manifest.transactions.map((e) => e.signature);
    expect(new Set(sigs).size).toBe(sigs.length);
  });
});
