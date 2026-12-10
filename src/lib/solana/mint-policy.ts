/**
 * Token program and Token-2022 extension compatibility policy (TOKEN_2022_POLICY.md).
 * Input is the `jsonParsed` getAccountInfo / getMultipleAccounts result from Solana RPC. RPC is used
 * only to inspect on-chain mint state, never for market data.
 */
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
}

export interface ParsedAccountInfo {
  owner: string;
  data: unknown;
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
  if (program === "token-2022") {
    const list = parsed.info.extensions;
    if (list !== undefined && !Array.isArray(list)) return fail("EXT_UNSUPPORTED", program);
    for (const ext of (list as { extension?: unknown }[] | undefined) ?? []) {
      const name = typeof ext?.extension === "string" ? ext.extension : "unknown";
      extensions.push(name);
      if (ALLOWED_EXTENSIONS.has(name)) continue;
      rejections.add(REJECT_BY_EXTENSION[name] ?? "EXT_UNSUPPORTED");
    }
  }
  return { ok: rejections.size === 0, program, decimals, extensions, rejections: [...rejections] };
}
