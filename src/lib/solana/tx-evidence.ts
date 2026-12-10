import type { ParsedInstruction, ParsedTx } from "./rpc";

/**
 * Pure analysis of the payer side of a finalized transaction. Everything here comes from chain data
 * (balances, fee, parsed instructions and inner instructions). Nothing Jupiter or the client
 * reported is used. Ambiguous or missing evidence is returned as `insufficient`, which the payment
 * service turns into Requires Review, never Paid.
 */

export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const SPL_TOKEN_PROGRAMS = new Set(["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]);
/** Rent for a 165 byte SPL token account. Upper bound for ATA rent the payer may fund for the recipient. */
export const DEFAULT_TOKEN_ACCOUNT_RENT = 2_039_280n;

export type EvidenceMismatch =
  | "unrelated_transfer"
  | "unexplained_sol_debit"
  | "unrelated_token_debit"
  | "input_mismatch"
  | "input_exceeds_authorized";
export type EvidenceInsufficient = "missing_fee" | "missing_instructions" | "missing_balances" | "unparsed_system_instruction";

export interface PayerEvidenceParams {
  payer: string;
  recipientAta: string;
  inputMint: string;
  wrappedSolMint: string;
  /** Amount the Jupiter order authorized the payer to spend. Hard cap on the computed input. */
  authorizedInput: bigint;
  /** Largest rent the payer may fund for creating the recipient's USDC account. */
  maxAtaRentLamports: bigint;
  /** Rent for each new payer owned token account that persists after the transaction. */
  ownedAccountRentLamports: bigint;
}

export interface PayerEvidence {
  feeLamports: bigint;
  /** Net lamports that left the payer account (pre minus post). */
  netDebitLamports: bigint;
  ataRentLamports: bigint;
  ownedAccountRentLamports: bigint;
  /** Real swap input in base units of the input mint. */
  swapInputBaseUnits: bigint;
}

export type PayerEvidenceResult =
  | { kind: "ok"; evidence: PayerEvidence }
  | { kind: "mismatch"; reason: EvidenceMismatch }
  | { kind: "insufficient"; reason: EvidenceInsufficient };

interface Parsed {
  type: string;
  info: Record<string, unknown>;
}

function parsedOf(ix: ParsedInstruction): Parsed | null {
  const p = ix.parsed;
  if (!p || typeof p !== "object") return null;
  const { type, info } = p as { type?: unknown; info?: unknown };
  if (typeof type !== "string" || !info || typeof info !== "object") return null;
  return { type, info: info as Record<string, unknown> };
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const lamportsOf = (v: unknown): bigint | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : typeof v === "string" && /^\d+$/.test(v) ? BigInt(v) : null);

/** Top level and inner instructions in one list. */
export function allInstructions(tx: ParsedTx): ParsedInstruction[] | null {
  const top = tx.transaction.message.instructions;
  const inner = tx.meta?.innerInstructions;
  if (!top || !inner) return null;
  return [...top, ...inner.flatMap((i) => i.instructions)];
}

const balanceSum = (list: NonNullable<ParsedTx["meta"]>["preTokenBalances"], owner: string, mint: string) =>
  (list ?? []).filter((b) => b.owner === owner && b.mint === mint).reduce((acc, b) => acc + BigInt(b.uiTokenAmount.amount), 0n);

export function analyzePayerSide(tx: ParsedTx, p: PayerEvidenceParams): PayerEvidenceResult {
  const meta = tx.meta;
  if (!meta) return { kind: "insufficient", reason: "missing_balances" };
  const keys = tx.transaction.message.accountKeys;
  const idx = keys.findIndex((k) => k.pubkey === p.payer);
  const pre = meta.preBalances[idx];
  const post = meta.postBalances[idx];
  if (idx < 0 || pre === undefined || post === undefined) return { kind: "insufficient", reason: "missing_balances" };
  const instructions = allInstructions(tx);
  if (!instructions) return { kind: "insufficient", reason: "missing_instructions" };
  const feePayer = keys[0]?.pubkey;
  if (feePayer === p.payer && meta.fee === undefined) return { kind: "insufficient", reason: "missing_fee" };
  const fee = feePayer === p.payer ? BigInt(meta.fee ?? 0) : 0n;
  const net = BigInt(pre) - BigInt(post);

  // Token accounts the payer owns: from balances and from initializeAccount instructions (temporary wSOL accounts).
  const payerOwned = new Set<string>([p.payer]);
  for (const list of [meta.preTokenBalances, meta.postTokenBalances]) {
    for (const b of list ?? []) {
      const key = keys[b.accountIndex]?.pubkey;
      if (key && b.owner === p.payer) payerOwned.add(key);
    }
  }
  for (const ix of instructions) {
    if (!SPL_TOKEN_PROGRAMS.has(ix.programId)) continue;
    const parsed = parsedOf(ix);
    if (parsed && parsed.type.startsWith("initializeAccount") && str(parsed.info.owner) === p.payer) {
      const account = str(parsed.info.account);
      if (account) payerOwned.add(account);
    }
  }

  // Every lamport debit from the payer goes through the system program. Classify the destinations.
  let debitTotal = 0n;
  let ataRentPaid = 0n;
  for (const ix of instructions) {
    if (ix.programId !== SYSTEM_PROGRAM) continue;
    const parsed = parsedOf(ix);
    if (!parsed) return { kind: "insufficient", reason: "unparsed_system_instruction" };
    if (!["transfer", "transferWithSeed", "createAccount", "createAccountWithSeed"].includes(parsed.type)) continue;
    if (str(parsed.info.source) !== p.payer) continue;
    const destination = str(parsed.info.destination) ?? str(parsed.info.newAccount);
    const amount = lamportsOf(parsed.info.lamports);
    if (!destination || amount === null) return { kind: "insufficient", reason: "unparsed_system_instruction" };
    if (destination === p.recipientAta) ataRentPaid += amount;
    else if (!payerOwned.has(destination)) return { kind: "mismatch", reason: "unrelated_transfer" };
    debitTotal += amount;
  }
  // Credits (closing temporary accounts) can only reduce the net debit, so it can never exceed the explicit debits plus the fee.
  if (net - fee > debitTotal) return { kind: "mismatch", reason: "unexplained_sol_debit" };

  // No token other than the input may leave the payer.
  const mints = new Set<string>();
  for (const b of [...(meta.preTokenBalances ?? []), ...(meta.postTokenBalances ?? [])]) if (b.owner === p.payer) mints.add(b.mint);
  for (const mint of mints) {
    if (mint === p.inputMint || (p.inputMint === p.wrappedSolMint && mint === p.wrappedSolMint)) continue;
    if (balanceSum(meta.postTokenBalances, p.payer, mint) < balanceSum(meta.preTokenBalances, p.payer, mint)) {
      return { kind: "mismatch", reason: "unrelated_token_debit" };
    }
  }

  const ataRent = ataRentPaid > p.maxAtaRentLamports ? p.maxAtaRentLamports : ataRentPaid;
  const preOwned = new Set((meta.preTokenBalances ?? []).filter((b) => b.owner === p.payer).map((b) => b.accountIndex));
  const newOwned = (meta.postTokenBalances ?? []).filter((b) => b.owner === p.payer && b.mint !== p.wrappedSolMint && !preOwned.has(b.accountIndex)).length;
  const ownedRent = BigInt(newOwned) * p.ownedAccountRentLamports;
  const residual = net - fee - ataRent - ownedRent;

  let swapInput: bigint;
  if (p.inputMint === p.wrappedSolMint) {
    const wsolDrop = balanceSum(meta.preTokenBalances, p.payer, p.wrappedSolMint) - balanceSum(meta.postTokenBalances, p.payer, p.wrappedSolMint);
    swapInput = residual + wsolDrop;
  } else {
    // SPL input: nothing beyond fee, recipient ATA rent and new owned account rent may leave in SOL.
    if (residual > 0n) return { kind: "mismatch", reason: "unexplained_sol_debit" };
    swapInput = balanceSum(meta.preTokenBalances, p.payer, p.inputMint) - balanceSum(meta.postTokenBalances, p.payer, p.inputMint);
  }
  if (swapInput <= 0n) return { kind: "mismatch", reason: "input_mismatch" };
  if (swapInput > p.authorizedInput) return { kind: "mismatch", reason: "input_exceeds_authorized" };
  return {
    kind: "ok",
    evidence: { feeLamports: fee, netDebitLamports: net, ataRentLamports: ataRent, ownedAccountRentLamports: ownedRent, swapInputBaseUnits: swapInput },
  };
}
