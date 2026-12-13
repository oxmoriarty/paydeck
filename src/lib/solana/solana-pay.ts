/**
 * Solana Pay transfer request parser. Pure, no I/O.
 *
 *   solana:<recipient>?amount=<decimal>&spl-token=<mint>&reference=<key>&label=<text>&message=<text>&memo=<text>
 *
 * Only transfer requests are supported. A transaction request (`solana:https://...`) asks the app to fetch and sign
 * a transaction built by a third party, so it is refused. Paydeck needs an exact amount to lock it, so a request
 * without one is refused too. Nothing here is trusted beyond syntax: the recipient still goes through the wallet address
 * safety check, and the amount is converted with the mint's real decimals on the server.
 *
 * Spec: https://docs.solanapay.com/spec (the transfer request section).
 */
import { parseSolanaAddress } from "./address";

export const MAX_REFERENCES = 5;
export const MAX_MEMO_BYTES = 200;
export const MAX_LABEL_CHARS = 64;
export const MAX_MESSAGE_CHARS = 160;

export interface TransferRequest {
  recipient: string;
  /** Decimal amount in whole token units (SOL when there is no `splToken`), exactly as requested. Greater than zero. */
  amount: string;
  /** Mint of the token. Null means native SOL. */
  splToken: string | null;
  /** Read-only, non-signer account keys to attach to the transfer instruction. Unique. */
  references: string[];
  /** Untrusted display text, already cleaned of control and direction characters and length capped. */
  label: string | null;
  message: string | null;
  /** Text for the Memo program, exactly as requested (at most MAX_MEMO_BYTES bytes of UTF-8, no control characters). */
  memo: string | null;
}

export type TransferRequestError =
  | "transaction_request"
  | "not_transfer_request"
  | "recipient_invalid"
  | "amount_missing"
  | "amount_invalid"
  | "token_invalid"
  | "reference_invalid"
  | "too_many_references"
  | "memo_invalid"
  | "duplicate_field";

export const TRANSFER_REQUEST_MESSAGES: Record<TransferRequestError, string> = {
  transaction_request: "This QR code is a Solana Pay transaction request, which asks to sign a transaction built by someone else. Paydeck does not support those, so nothing was opened.",
  not_transfer_request: "That is not a Solana Pay transfer request.",
  recipient_invalid: "The recipient address in this Solana Pay request is not a valid Solana wallet address.",
  amount_missing: "This Solana Pay request has no amount. Paydeck needs an exact amount to pay it.",
  amount_invalid: "The amount in this Solana Pay request is not valid.",
  token_invalid: "The token in this Solana Pay request is not a valid token address.",
  reference_invalid: "A reference in this Solana Pay request is not a valid address.",
  too_many_references: `This Solana Pay request has more than ${MAX_REFERENCES} references.`,
  memo_invalid: "The memo in this Solana Pay request is not valid.",
  duplicate_field: "This Solana Pay request repeats a field that may appear only once.",
};

export type TransferRequestResult = { ok: true; request: TransferRequest } | { ok: false; error: TransferRequestError };

const bad = (error: TransferRequestError): TransferRequestResult => ({ ok: false, error });

/**
 * Display text from an untrusted source: control characters, line breaks, zero width and direction override
 * characters are removed, runs of spaces collapse, and the length is capped. Returned as plain text, never markup.
 */
export function cleanDisplayText(raw: string, maxChars: number): string | null {
  const text = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  const chars = Array.from(text);
  return chars.length > maxChars ? `${chars.slice(0, maxChars - 3).join("")}...` : text;
}

/** True when the text uses the `solana:` scheme, whatever follows. */
export const isSolanaUri = (text: string) => /^solana:/i.test(text.trim());

export function parseTransferRequest(raw: string): TransferRequestResult {
  const text = raw.trim();
  const m = /^solana:([^?]*)(?:\?(.*))?$/is.exec(text);
  if (!m) return bad("not_transfer_request");
  let target = m[1];
  try {
    target = decodeURIComponent(target);
  } catch {
    return bad("recipient_invalid");
  }
  // A transaction request carries a link where the recipient would be.
  if (/^https?:/i.test(target) || target.includes("/")) return bad("transaction_request");
  const recipient = parseSolanaAddress(target);
  if (!recipient || recipient !== target) return bad("recipient_invalid");

  const params = new URLSearchParams(m[2] ?? "");
  const once = (key: string): string | null | "dup" => {
    const all = params.getAll(key);
    if (all.length > 1) return "dup";
    return all.length === 1 ? all[0] : null;
  };
  const amountRaw = once("amount");
  const tokenRaw = once("spl-token");
  const labelRaw = once("label");
  const messageRaw = once("message");
  const memoRaw = once("memo");
  if ([amountRaw, tokenRaw, labelRaw, messageRaw, memoRaw].includes("dup")) return bad("duplicate_field");

  if (amountRaw === null) return bad("amount_missing");
  // Plain decimal only: no sign, no exponent, no thousands separators, no more than 18 fractional digits.
  if (!/^(\d{1,18})(\.\d{1,18})?$/.test(amountRaw as string) || /^0*(\.0*)?$/.test(amountRaw as string)) return bad("amount_invalid");

  let splToken: string | null = null;
  if (tokenRaw !== null) {
    splToken = parseSolanaAddress(tokenRaw as string);
    if (!splToken || splToken !== tokenRaw) return bad("token_invalid");
  }

  const references: string[] = [];
  for (const ref of params.getAll("reference")) {
    const key = parseSolanaAddress(ref);
    if (!key || key !== ref) return bad("reference_invalid");
    if (!references.includes(key)) references.push(key);
  }
  if (references.length > MAX_REFERENCES) return bad("too_many_references");
  if (references.includes(recipient)) return bad("reference_invalid");

  let memo: string | null = null;
  if (memoRaw !== null) {
    const m2 = memoRaw as string;
    if (m2.length === 0 || /[\u0000-\u001f\u007f-\u009f]/.test(m2) || new TextEncoder().encode(m2).length > MAX_MEMO_BYTES) return bad("memo_invalid");
    memo = m2;
  }

  return {
    ok: true,
    request: {
      recipient,
      amount: amountRaw as string,
      splToken,
      references,
      label: labelRaw === null ? null : cleanDisplayText(labelRaw as string, MAX_LABEL_CHARS),
      message: messageRaw === null ? null : cleanDisplayText(messageRaw as string, MAX_MESSAGE_CHARS),
      memo,
    },
  };
}
