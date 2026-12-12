/**
 * Token program and Token-2022 extension compatibility policy (TOKEN_2022_POLICY.md).
 * Input is the `jsonParsed` getAccountInfo / getMultipleAccounts result from Solana RPC. RPC is used
 * only to inspect on-chain mint state, never for market data.
 */
import { parseTransferFeeSchedule, type TransferFeeSchedule } from "./transfer-fee";

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

/** Extensions that carry metadata only and do not alter transfer semantics. */
const ALLOWED_EXTENSIONS = new Set(["metadataPointer", "tokenMetadata"]);

export type MintRejection =
  | "MINT_NOT_FOUND"
  | "MINT_NOT_A_MINT"
  | "PROGRAM_UNSUPPORTED"
  | "EXT_TRANSFER_FEE"
  | "EXT_TRANSFER_HOOK"
  | "EXT_CONFIDENTIAL_TRANSFER"
  | "EXT_NON_TRANSFERABLE"
  | "EXT_UNSUPPORTED";

export interface MintInspection {
  ok: boolean;
  program: "token" | "token-2022" | null;
  decimals: number | null;
  extensions: string[];
  rejections: MintRejection[];
  /**
   * Set only for a Token-2022 mint whose transferFeeConfig could be read. The larger of the older and
   * newer fee schedules is used (the newer one applies from its epoch, so this is conservative).
   * A fee config that cannot be parsed stays rejected as EXT_TRANSFER_FEE.
   */
  transferFee?: { bps: number; maximumFee: bigint } | null;
  /**
   * The full fee schedule (older fee, newer fee and the epoch it starts) when it could be read exactly. Null when the mint
   * has a transfer fee whose schedule is incomplete. Payments need it to compute the exact fee, so a null schedule means ineligible.
   */
  transferFeeSchedule?: TransferFeeSchedule | null;
}

/** True when the mint carries the TransferFeeConfig extension (whether or not it could be parsed). */
export const hasTransferFeeExtension = (m: Pick<MintInspection, "extensions"> | null | undefined): boolean => !!m && m.extensions.includes("transferFeeConfig");

/**
 * Fee tokens are only usable when the single setting TOKEN_2022_TRANSFER_FEE_SUPPORT is on. When it is off a token with
 * a transfer fee is rejected as unsupported everywhere.
 */
export function applyTransferFeePolicy(inspection: MintInspection, supportEnabled: boolean): MintInspection {
  if (supportEnabled || !hasTransferFeeExtension(inspection)) return inspection;
  const rejections = inspection.rejections.includes("EXT_TRANSFER_FEE") ? inspection.rejections : [...inspection.rejections, "EXT_TRANSFER_FEE" as const];
  return { ...inspection, ok: false, rejections, transferFee: null, transferFeeSchedule: null };
}

export interface ParsedAccountInfo {
  owner: string;
  data: unknown;
}

function parseFee(state: unknown): { bps: number; maximumFee: bigint } | null {
  const s = state as { olderTransferFee?: unknown; newerTransferFee?: unknown } | undefined;
  if (!s || typeof s !== "object") return null;
  let bps = -1;
  let max = -1n;
  for (const f of [s.olderTransferFee, s.newerTransferFee]) {
    const x = f as { transferFeeBasisPoints?: unknown; maximumFee?: unknown } | undefined;
    if (!x || typeof x !== "object") return null;
    const b = x.transferFeeBasisPoints;
    const m = x.maximumFee;
    if (typeof b !== "number" || !Number.isInteger(b) || b < 0 || b > 10_000) return null;
    if ((typeof m !== "number" && typeof m !== "string") || !/^\d{1,20}$/.test(String(m))) return null;
    bps = Math.max(bps, b);
    max = BigInt(m) > max ? BigInt(m) : max;
  }
  return { bps, maximumFee: max };
}

const REJECT_BY_EXTENSION: Record<string, MintRejection> = {
  transferFeeConfig: "EXT_TRANSFER_FEE",
  transferHook: "EXT_TRANSFER_HOOK",
  confidentialTransferMint: "EXT_CONFIDENTIAL_TRANSFER",
  confidentialTransferFeeConfig: "EXT_CONFIDENTIAL_TRANSFER",
  nonTransferable: "EXT_NON_TRANSFERABLE",
};

export function inspectMint(account: ParsedAccountInfo | null): MintInspection {
  const fail = (r: MintRejection, program: MintInspection["program"] = null): MintInspection => ({
    ok: false,
    program,
    decimals: null,
    extensions: [],
    rejections: [r],
  });
  if (!account) return fail("MINT_NOT_FOUND");

  const program = account.owner === TOKEN_PROGRAM ? "token" : account.owner === TOKEN_2022_PROGRAM ? "token-2022" : null;
  if (!program) return fail("PROGRAM_UNSUPPORTED");

  const data = account.data as { parsed?: { type?: string; info?: Record<string, unknown> } } | undefined;
  const parsed = data?.parsed;
  if (!parsed || parsed.type !== "mint" || !parsed.info) return fail("MINT_NOT_A_MINT", program);
  const decimals = typeof parsed.info.decimals === "number" ? parsed.info.decimals : null;
  if (decimals === null || parsed.info.isInitialized === false) return fail("MINT_NOT_A_MINT", program);

  const extensions: string[] = [];
  const rejections = new Set<MintRejection>();
  let transferFee: { bps: number; maximumFee: bigint } | null = null;
  let transferFeeSchedule: TransferFeeSchedule | null = null;
  if (program === "token-2022") {
    const list = parsed.info.extensions;
    if (list !== undefined && !Array.isArray(list)) return fail("EXT_UNSUPPORTED", program);
    for (const ext of (list as { extension?: unknown }[] | undefined) ?? []) {
      const name = typeof ext?.extension === "string" ? ext.extension : "unknown";
      extensions.push(name);
      if (ALLOWED_EXTENSIONS.has(name)) continue;
      if (name === "transferFeeConfig") {
        transferFee = parseFee((ext as { state?: unknown }).state);
        transferFeeSchedule = parseTransferFeeSchedule((ext as { state?: unknown }).state);
        if (transferFee) continue;
      }
      rejections.add(REJECT_BY_EXTENSION[name] ?? "EXT_UNSUPPORTED");
    }
  }
  return { ok: rejections.size === 0, program, decimals, extensions, rejections: [...rejections], transferFee, transferFeeSchedule };
}
