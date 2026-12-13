/**
 * QR and manual entry payload parser. Pure, no I/O, safe in the browser and on the server.
 *
 * Only two Paydeck destinations exist: a merchant invoice (`/i/<reference>`) and a personal payment
 * destination (`/u/<username>`). A payload yields a reference or username and nothing else. Amounts,
 * recipients, wallet addresses and statuses in a payload are never read: a query string or fragment
 * makes the payload unsupported, so a crafted code cannot smuggle a value into a later step. Every
 * authoritative fact is fetched from the backend after navigation.
 *
 * Nothing here ever opens a URL. The result is an internal path the caller may navigate to.
 */
import { loginUrlFor } from "../auth/return-to";
import { parseSolanaAddress } from "../solana/address";
import { isSolanaUri, parseTransferRequest, TRANSFER_REQUEST_MESSAGES, type TransferRequest } from "../solana/solana-pay";

export const MAX_PAYLOAD_LENGTH = 512;

const INVOICE_REF = /^inv_[A-Za-z0-9_-]{20,40}$/;
const USERNAME = /^[a-z0-9_]{3,20}$/;

export type QrDestination =
  | { kind: "invoice"; reference: string; path: string }
  | { kind: "personal"; username: string; path: string }
  /** A plain Solana wallet address. The Pay page checks it on chain like a pasted address. */
  | { kind: "address"; address: string; path: string }
  /** A Solana Pay transfer request. The Pay page asks the server to validate it and prefill a locked payment. */
  | { kind: "transfer"; request: TransferRequest; uri: string; path: string };

export type QrRejectReason = "empty" | "too_long" | "malformed" | "not_paydeck" | "unsupported" | "transaction_request" | "bad_transfer_request";

export type QrParseResult =
  | { ok: true; destination: QrDestination }
  | { ok: false; reason: QrRejectReason; /** Specific text to show, when the reason alone is not enough. */ message?: string };

export type ParseOptions = {
  /** Origins that count as Paydeck, for example `https://paydeck.example`. Compared exactly. */
  allowedOrigins: readonly string[];
  /** Manual entry may also be a bare invoice reference or a username. A scanned QR may not. */
  allowBare?: boolean;
  /**
   * Also accept a plain Solana wallet address and a Solana Pay transfer request (the in app scanner). Off by default so
   * a Paydeck only caller never sees them. A Solana Pay transaction request is refused either way.
   */
  allowSolana?: boolean;
};

function invoice(reference: string): QrParseResult {
  return { ok: true, destination: { kind: "invoice", reference, path: `/i/${reference}` } };
}

function personal(username: string): QrParseResult {
  return { ok: true, destination: { kind: "personal", username, path: `/u/${username}` } };
}

function normalizeOrigin(origin: string): string | null {
  try {
    const u = new URL(origin);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

function fromPath(pathname: string): QrParseResult {
  const parts = pathname.split("/");
  // ["", "i", ref] or ["", "i", ref, ""] for a trailing slash.
  if (parts.length === 4 && parts[3] === "") parts.pop();
  if (parts.length !== 3 || parts[0] !== "") return { ok: false, reason: "unsupported" };
  if (parts[1] === "i") return INVOICE_REF.test(parts[2]) ? invoice(parts[2]) : { ok: false, reason: "malformed" };
  if (parts[1] === "u") {
    const name = parts[2].toLowerCase();
    return USERNAME.test(name) ? personal(name) : { ok: false, reason: "malformed" };
  }
  return { ok: false, reason: "unsupported" };
}

export function parseQrPayload(raw: unknown, options: ParseOptions): QrParseResult {
  if (typeof raw !== "string") return { ok: false, reason: "malformed" };
  const text = raw.trim();
  if (text.length === 0) return { ok: false, reason: "empty" };
  if (text.length > MAX_PAYLOAD_LENGTH) return { ok: false, reason: "too_long" };
  // Control characters, spaces inside, backslashes and any non ASCII character (lookalike hosts,
  // right to left marks, zero width characters) are never valid in a Paydeck payload.
  if (/[^\x21-\x7e]/.test(text) || text.includes("\\")) return { ok: false, reason: "malformed" };

  if (options.allowBare) {
    if (INVOICE_REF.test(text)) return invoice(text);
    const bare = text.replace(/^@/, "").toLowerCase();
    if (USERNAME.test(bare)) return personal(bare);
  }

  if (options.allowSolana) {
    const address = parseSolanaAddress(text);
    if (address && address === text) return { ok: true, destination: { kind: "address", address, path: `/app/pay?address=${address}` } };
  }
  if (isSolanaUri(text)) {
    if (!options.allowSolana) return { ok: false, reason: "not_paydeck" };
    const r = parseTransferRequest(text);
    if (!r.ok) {
      return { ok: false, reason: r.error === "transaction_request" ? "transaction_request" : "bad_transfer_request", message: TRANSFER_REQUEST_MESSAGES[r.error] };
    }
    return { ok: true, destination: { kind: "transfer", request: r.request, uri: text, path: `/app/pay?sp=${encodeURIComponent(text)}` } };
  }

  // Anything with a scheme must be an http(s) URL on an allowed origin. javascript:, data:, intent:,
  // solana: and every other scheme are not Paydeck payloads.
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(text);
  if (!scheme) return { ok: false, reason: "not_paydeck" };
  if (!/^https?$/i.test(scheme[1])) return { ok: false, reason: "not_paydeck" };

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const allowed = options.allowedOrigins.map(normalizeOrigin).filter((o): o is string => o !== null);
  if (url.username || url.password || !allowed.includes(url.origin)) return { ok: false, reason: "not_paydeck" };
  // Query strings and fragments can carry amounts or other values that must never be trusted.
  if (url.search || url.hash || text.includes("?") || text.includes("#")) return { ok: false, reason: "unsupported" };
  // The parser would silently resolve dot segments, so the text must already be in its final form.
  if (/\/\.\.?(\/|$)/.test(text)) return { ok: false, reason: "malformed" };
  if (url.pathname.includes("%")) return { ok: false, reason: "malformed" };
  return fromPath(url.pathname);
}

/**
 * Where to send the person for a parsed destination. Invoices are public: signed in payers get the
 * multi token checkout and signed out visitors get the guest or login options on that same page.
 * A personal destination needs an account, so a signed out person goes to login with the
 * destination preserved (the validator in return-to.ts decides what survives).
 */
export function destinationHref(destination: QrDestination, authenticated: boolean): string {
  if (destination.kind === "invoice") return destination.path;
  // A wallet address or transfer request is a payment from an account. It is only ever opened inside the app.
  if (destination.kind === "address" || destination.kind === "transfer") return authenticated ? destination.path : "/login";
  const pay = `/app/pay?to=${destination.username}`;
  if (authenticated) return pay;
  return loginUrlFor("/app/pay", `?to=${destination.username}`);
}

const MESSAGES: Record<QrRejectReason, string> = {
  empty: "Nothing to read. Paste a Paydeck invoice link, an invoice reference or a username.",
  too_long: "That code is too long to be a Paydeck code.",
  malformed: "That does not look like a valid Paydeck code.",
  not_paydeck: "That is not a Paydeck code, so it was not opened.",
  unsupported: "That Paydeck link is not a supported invoice or payment code.",
  transaction_request: TRANSFER_REQUEST_MESSAGES.transaction_request,
  bad_transfer_request: "That Solana Pay request is not valid, so it was not opened.",
};

export function rejectMessage(reason: QrRejectReason): string {
  return MESSAGES[reason];
}
