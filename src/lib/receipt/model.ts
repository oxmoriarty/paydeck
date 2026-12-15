/**
 * Framework free receipt model. One function turns a stored payment (the `payment_receipt` view) into the rows shown on the
 * details page and printed on the shared receipt file, so the page, the PNG and the PDF always agree.
 * Nothing here fetches anything. Only stored values are used, and a value that is not stored is left out.
 */
import { formatMinor } from "../invoices/currency";
import type { ReceiptView } from "../invoices/types";
import { fromBaseUnitsString } from "../payments/amount";
import { usdc } from "../format/usdc";

export type ReceiptKind = "payment" | "invoice" | "guest_invoice" | "sent_as_is";

/** Short names shown in the type pill and on the receipt. A guest invoice payment is still an invoice payment. */
export const KIND_LABEL: Record<ReceiptKind, string> = {
  payment: "Payment",
  invoice: "Invoice payment",
  guest_invoice: "Invoice payment",
  sent_as_is: "Send as is",
};

export type StatusTone = "success" | "pending" | "danger" | "warn";
export interface ReceiptStatus {
  label: "Successful" | "Pending" | "Failed" | "Expired" | "Needs review" | "Underpaid";
  tone: StatusTone;
}

export interface TokenInfo {
  symbol: string;
  decimals: number | null;
}

/** The part of the receipt view the model reads. `input_*` fields are saved with newer payments and may be missing. */
export type ReceiptPayment = ReceiptView["payment"] & {
  input_symbol?: string | null;
  input_name?: string | null;
  input_decimals?: number | null;
};

export interface ReceiptRow {
  id: string;
  label: string;
  value: string;
  /** Full text to copy (a wallet address, the reference or the transaction signature). */
  copy?: string;
  /** Shorten in the middle for display. */
  truncate?: boolean;
  /** An ISO time the page formats in the viewer's time zone. */
  iso?: string;
}

export interface ReceiptModel {
  kind: ReceiptKind;
  typeLabel: string;
  status: ReceiptStatus;
  /** The main amount, or null while nothing is known to be received. */
  amount: string | null;
  /** The token behind the main amount (symbol shown in the receipt header). */
  token: TokenInfo;
  /** ISO time for the hero and the file: finalized, else submitted, else created. */
  iso: string;
  reference: string;
  signature: string | null;
  solscanUrl: string | null;
  /** The short notice for underpaid invoices and Send as is, or null. */
  notice: string | null;
  confirmed: boolean;
  /** Rows of the details card, in order. Only rows that apply are present. */
  details: ReceiptRow[];
  /** Label and value pairs of the shared receipt file. */
  file: ReceiptRow[];
  /** The wallet that received the funds, for the receipt file. */
  recipientWallet: string;
}

export interface ReceiptInputs {
  view: ReceiptView;
  usdcMint: string;
  /** Symbol and decimals of the token received. Only needed for Send as is. */
  outputToken?: TokenInfo | null;
  /** Symbol and decimals of the paying token, from the stored fields or a lookup. */
  inputToken?: TokenInfo | null;
}

export const shortAddress = (a: string): string => (a.length > 9 ? `${a.slice(0, 4)}...${a.slice(-4)}` : a);

/** Middle truncation for long references and signatures. */
export function truncateMiddle(text: string, head = 6, tail = 6): string {
  return text.length <= head + tail + 3 ? text : `${text.slice(0, head)}...${text.slice(-tail)}`;
}

/** Link to a transaction on Solscan. Mainnet unless `devnet` is set (the app has no devnet setting on main, so callers pass false). */
export function solscanTxUrl(signature: string, devnet = false): string {
  return `https://solscan.io/tx/${encodeURIComponent(signature)}${devnet ? "?cluster=devnet" : ""}`;
}

export function receiptKind(view: ReceiptView, usdcMint: string): ReceiptKind {
  if (view.payment.output_mint !== usdcMint) return "sent_as_is";
  if (view.invoice) return view.payment.payer_user_id === null ? "guest_invoice" : "invoice";
  return "payment";
}

export function receiptStatus(view: ReceiptView): ReceiptStatus {
  const p = view.payment;
  switch (p.payment_status) {
    case "confirmed":
      if (p.verification_status !== "verified") return { label: "Pending", tone: "pending" };
      return view.invoice?.status === "underpaid" ? { label: "Underpaid", tone: "warn" } : { label: "Successful", tone: "success" };
    case "failed":
      return { label: "Failed", tone: "danger" };
    case "expired":
      return { label: "Expired", tone: "danger" };
    case "requires_review":
      return { label: "Needs review", tone: "warn" };
    default:
      return { label: "Pending", tone: "pending" };
  }
}

/** Exact token text such as "0.5 SOL". Without known decimals only the symbol is returned (no amount is invented). */
export function tokenAmountText(units: string | null, token: TokenInfo): string {
  if (!units || token.decimals === null || !/^\d{1,30}$/.test(units)) return token.symbol;
  return `${fromBaseUnitsString(units, token.decimals, token.decimals)} ${token.symbol}`;
}

function who(name: string | null, username: string | null, address: string): { value: string; copy?: string } {
  if (name) return { value: name };
  if (username) return { value: `@${username}` };
  return { value: shortAddress(address), copy: address };
}

export function buildReceipt(input: ReceiptInputs): ReceiptModel {
  const { view, usdcMint } = input;
  const p = view.payment as ReceiptPayment;
  const inv = view.invoice;
  const kind = receiptKind(view, usdcMint);
  const status = receiptStatus(view);
  const confirmed = p.payment_status === "confirmed" && p.verification_status === "verified";
  const sentAsIs = kind === "sent_as_is";
  const token: TokenInfo = sentAsIs ? (input.outputToken ?? { symbol: shortAddress(p.output_mint), decimals: null }) : { symbol: "USDC", decimals: 6 };
  const received = confirmed && p.output_usdc_value ? (sentAsIs ? tokenAmountText(p.output_usdc_value, token) : usdc(p.output_usdc_value)) : null;
  const underpaid = status.label === "Underpaid";
  // An invoice shows its own amount in its own currency. An underpaid one shows what actually arrived.
  const amount = inv && !underpaid ? formatMinor(inv.amount_minor, inv.currency_code) : received;
  const iso = p.finalized_at ?? p.submitted_at ?? p.created_at;
  const signature = p.transaction_signature;

  const from = who(null, view.payer_username, p.payer_wallet_address);
  const fromValue = view.payer_username || p.payer_user_id !== null ? from.value : `Guest wallet ${shortAddress(p.payer_wallet_address)}`;
  const to = who(view.recipient_business_name, view.recipient_username, p.recipient_wallet_address);
  const converted = p.input_mint !== p.output_mint;
  const paidWith = converted && input.inputToken && p.input_amount_base_units ? tokenAmountText(p.input_amount_base_units, input.inputToken) : null;
  const excess = inv?.excess_usdc_base_units && inv.excess_usdc_base_units !== "0" ? usdc(inv.excess_usdc_base_units) : null;

  const details: ReceiptRow[] = [];
  const add = (rows: ReceiptRow[], r: Omit<ReceiptRow, "id"> & { id?: string }) => rows.push({ id: r.id ?? r.label.toLowerCase().replace(/\W+/g, "-"), ...r });
  add(details, { label: "From", value: fromValue, copy: from.copy });
  add(details, { label: "To", value: to.value, copy: to.copy });
  if (paidWith) add(details, { label: "Paid with", value: paidWith });
  if (received) add(details, { label: "Received", value: received });
  if (inv) {
    add(details, { label: "Invoice", value: inv.description });
    add(details, { label: "Invoice number", value: inv.reference, copy: inv.reference, truncate: true });
    add(details, { label: "Invoice amount", value: formatMinor(inv.amount_minor, inv.currency_code) });
  }
  if (excess) add(details, { label: "Extra received", value: excess });
  add(details, { label: "Date", value: "", iso });
  add(details, { label: "Reference", value: p.reference, copy: p.reference, truncate: true });
  if (signature) add(details, { label: "Transaction", value: signature, copy: signature, truncate: true });

  const file: ReceiptRow[] = [];
  add(file, { label: "Type", value: KIND_LABEL[kind] });
  add(file, { label: "Sent by", value: fromValue });
  add(file, { label: "Sent to", value: to.value });
  add(file, { label: "Recipient wallet", value: shortAddress(p.recipient_wallet_address) });
  if (paidWith) add(file, { label: "Paid with", value: paidWith });
  if (received) add(file, { label: "Amount received", value: received });
  if (inv) add(file, { label: "Invoice", value: inv.description });
  add(file, { label: "Status", value: status.label });
  add(file, { label: "Reference", value: p.reference });
  if (signature) add(file, { label: "Transaction", value: signature });

  const notice = underpaid ? "Received, but the invoice is still unpaid." : sentAsIs && confirmed ? `Received as ${token.symbol}. Not refundable in Paydeck.` : null;

  return {
    kind,
    typeLabel: KIND_LABEL[kind],
    status,
    amount,
    token,
    iso,
    reference: p.reference,
    signature,
    solscanUrl: signature ? solscanTxUrl(signature) : null,
    notice,
    confirmed,
    details,
    file,
    recipientWallet: p.recipient_wallet_address,
  };
}

/** Local style date and time such as "Mon, Oct 26, 7:03 AM". Pass a time zone for the server rendered files (UTC), none for the browser. */
export function formatWhen(iso: string, timeZone?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const text = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone }).format(d);
  return timeZone === "UTC" ? `${text} UTC` : text;
}

/** Names of the files offered for download. The reference is already limited to a safe pattern by the route. */
export const receiptFileName = (reference: string, ext: "png" | "pdf"): string => `paydeck-receipt-${reference}.${ext}`;
