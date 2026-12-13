import type { PGlite } from "@electric-sql/pglite";
import { BLOCKHASH } from "../fixtures/solana";
import { as } from "./db-harness";
import bs58 from "bs58";
import { RpcError, type ParsedTx, type SignatureStatus, type SolanaRpc, type TokenAccountInfo } from "@/lib/solana/rpc";
import { StoreError, type DbRpc, type NewPayment } from "@/lib/payments/store";

/** Calls SQL functions as service_role with named `p_*` arguments, mirroring Supabase `.rpc()`. */
export function pgliteRpc(db: PGlite): DbRpc {
  return async (fn, args) => {
    const names = Object.keys(args);
    const call = `select public.${fn}(${names.map((n, i) => `${n} := $${i + 1}`).join(", ")}) as r`;
    try {
      const rows = await as<{ r: unknown }>(db, { role: "service_role" }, call, names.map((n) => args[n]));
      return rows[0]?.r ?? null;
    } catch (e) {
      const code = (e as { code?: string }).code;
      throw new StoreError(code === "23505" ? "unique_violation" : "db_error");
    }
  };
}

export const IDS = {
  payer: "00000000-0000-4000-8000-0000000000a1",
  recipient: "00000000-0000-4000-8000-0000000000b1",
  other: "00000000-0000-4000-8000-0000000000c1",
};

export async function seedUsers(db: PGlite, wallets: { payer: string; recipient: string; other?: string }) {
  const svc = { role: "service_role" } as const;
  const rows: [string, string, string, string | undefined][] = [
    [IDS.payer, "payer", "personal", wallets.payer],
    [IDS.recipient, "shop", "merchant", wallets.recipient],
    [IDS.other, "other", "personal", wallets.other],
  ];
  for (const [id, name, type, wallet] of rows) {
    await db.query("insert into auth.users (id, email) values ($1, $2)", [id, `${name}@example.test`]);
    await as(db, svc, "insert into profiles (id, username, username_normalized, account_type) values ($1,$2,$2,$3)", [id, name, type]);
    if (wallet) await as(db, svc, "insert into wallets (user_id, address, verified_at) values ($1,$2,now())", [id, wallet]);
  }
}

export async function seedInvoice(db: PGlite, ref: string, target = 1_000_000, minimum = 990_000): Promise<string> {
  const r = await as<{ id: string }>(
    db,
    { role: "service_role" },
    `insert into invoices (reference, merchant_user_id, description, amount_minor, currency_code,
       settlement_target_usdc_base_units, minimum_settlement_usdc_base_units, expires_at)
     values ($1, $2, 'Fixture invoice', 1000, 'USD', $3, $4, now() + interval '1 day') returning id`,
    [ref, IDS.recipient, target, minimum],
  );
  return r[0].id;
}

export function newPayment(over: Partial<NewPayment> & { reference: string }): NewPayment {
  return {
    payer_user_id: IDS.payer,
    payer_wallet_address: "PayerWallet1111111111111111111111111111111111",
    recipient_user_id: IDS.recipient,
    recipient_wallet_address: "RecipientWallet11111111111111111111111111111",
    input_mint: "So11111111111111111111111111111111111111112",
    input_token_program: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    input_amount_base_units: "100000000",
    output_mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    output_token_program: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    jupiter_request_id: "fixture-request",
    jupiter_router: "metis",
    recent_blockhash: "Blockhash1",
    last_valid_block_height: "400000000",
    order_expires_at: new Date(Date.now() + 60_000).toISOString(),
    order_transaction: "AAAA",
    quote: { estimate: true },
    ...over,
  };
}

/** Test doubles for Jupiter and Solana RPC. Nothing here talks to a network. */
export class FakeRpc implements SolanaRpc {
  statuses = new Map<string, SignatureStatus>();
  txs = new Map<string, ParsedTx>();
  recent: string[] = [];
  blockhashValid = true;
  ataExists = false;
  down = false;
  private check() {
    if (this.down) throw new RpcError("unavailable");
  }
  async getSignatureStatus(s: string) {
    this.check();
    return this.statuses.get(s) ?? null;
  }
  async getFinalizedTransaction(s: string) {
    this.check();
    return this.txs.get(s) ?? null;
  }
  async isBlockhashValid() {
    this.check();
    return this.blockhashValid;
  }
  async getRecentSignatures() {
    this.check();
    return this.recent;
  }
  async accountExists(address?: string) {
    void address;
    this.check();
    return this.ataExists;
  }
  async getMinimumBalanceForRentExemption() {
    this.check();
    return 2_039_280n;
  }
  epoch = 700n;
  solLamports = 1_000_000_000n;
  feeLamports: bigint | null = 5_000n;
  async getEpoch() {
    this.check();
    return this.epoch;
  }
  async getBalance(address?: string) {
    void address;
    this.check();
    return this.solLamports;
  }
  async getFeeForMessage(message?: string) {
    void message;
    this.check();
    return this.feeLamports;
  }
  async getLatestBlockhash() {
    this.check();
    return { blockhash: BLOCKHASH, lastValidBlockHeight: 400_000_000n };
  }
  /** Address lookup table contents by table address. A table that is not set is reported as missing. */
  lookupTables = new Map<string, string[]>();
  async getAddressLookupTable(address: string) {
    this.check();
    return this.lookupTables.get(address) ?? null;
  }
  /** Token accounts by address. Tests set entries for the payer USDC account. */
  tokenAccounts = new Map<string, TokenAccountInfo>();
  sent: string[] = [];
  sendError: RpcError | null = null;
  async getTokenAccount(address: string) {
    this.check();
    return this.tokenAccounts.get(address) ?? null;
  }
  async sendTransaction(signed: string) {
    this.check();
    if (this.sendError) throw this.sendError;
    this.sent.push(signed);
    return this.sendSignature(signed);
  }
  /** First signature of the transaction, as the real RPC would return. */
  sendSignature = (signed: string) => bs58.encode(Buffer.from(signed, "base64").subarray(1, 65));
  finalize(sig: string, tx: ParsedTx) {
    this.statuses.set(sig, { confirmationStatus: "finalized", err: null });
    this.txs.set(sig, tx);
  }
}

