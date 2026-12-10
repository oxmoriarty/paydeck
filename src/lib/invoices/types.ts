import type { Fiat } from "../market/fx";

export const INVOICE_STATUSES = ["draft", "open", "processing", "paid", "underpaid", "expired", "cancelled"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

/** Spec names for the stored status codes. */
export const INVOICE_STATUS_LABEL: Record<InvoiceStatus, string> = {
  draft: "Draft",
  open: "Awaiting payment",
  processing: "Processing",
  paid: "Paid",
  underpaid: "Underpaid",
  expired: "Expired",
  cancelled: "Cancelled",
};

export const INVOICE_EXPIRY_SECONDS = { "15m": 900, "1h": 3600, "24h": 86400 } as const;
export type InvoiceExpiry = keyof typeof INVOICE_EXPIRY_SECONDS;
export const DEFAULT_INVOICE_EXPIRY: InvoiceExpiry = "15m";

export const REQUEST_EXPIRY_SECONDS = { "15m": 900, "1h": 3600, "24h": 86400, "7d": 604800 } as const;
export type RequestExpiry = keyof typeof REQUEST_EXPIRY_SECONDS;
export const DEFAULT_REQUEST_EXPIRY: RequestExpiry = "24h";

/** Row as returned by the invoice SQL functions. Numeric columns arrive as strings. */
export interface InvoiceRow {
  id: string;
  reference: string;
  merchant_user_id: string;
  description: string;
  amount_minor: string;
  currency_code: Fiat;
  settlement_target_usdc_base_units: string;
  minimum_settlement_usdc_base_units: string;
  settlement_tolerance_bps?: number | null;
  /** Chosen expiry length in seconds. Null for invoices created before drafts existed. */
  expiry_seconds?: number | null;
  status: InvoiceStatus;
  expires_at: string;
  consumed_by_payment_id: string | null;
  created_at: string;
  merchant_username: string | null;
  business_name: string | null;
  merchant_wallet: string | null;
}

export type RequestStatus = "pending" | "paid" | "underpaid" | "expired" | "cancelled";

export interface PaymentRequestRow {
  id: string;
  reference: string;
  requester_user_id: string;
  payer_username: string | null;
  amount_value: string;
  currency_code: string;
  amount_mode: "fiat" | "token";
  /** Token requests for a specific mint (not the legacy USDC request). Null otherwise. */
  token_mint?: string | null;
  token_decimals?: number | null;
  /** Exact requested quantity in token base units (string, never rounded). */
  token_amount_base_units?: string | null;
  description: string | null;
  expires_at: string;
  status: RequestStatus;
  created_at: string;
  requester_username: string | null;
  requester_display_name: string | null;
  requester_wallet?: string | null;
}

/** What a guest may see. No wallet, no merchant account identity, no internal ids. */
export interface PublicInvoice {
  reference: string;
  merchantName: string;
  description: string;
  amountMinor: string;
  currency: Fiat;
  expiresAt: string;
  status: InvoiceStatus;
  statusLabel: string;
  /** True only while the invoice can accept a payment. */
  payable: boolean;
  /** The USDC amount the merchant is owed, for payer side amount estimates. */
  settlementTargetUsdcBaseUnits: string;
  instructions: string;
}

export function toPublicInvoice(inv: InvoiceRow, now: number): PublicInvoice {
  const expired = inv.status === "open" && Date.parse(inv.expires_at) <= now;
  const status: InvoiceStatus = expired ? "expired" : inv.status;
  return {
    reference: inv.reference,
    merchantName: inv.business_name ?? "Merchant",
    description: inv.description,
    amountMinor: inv.amount_minor,
    currency: inv.currency_code,
    expiresAt: inv.expires_at,
    status,
    statusLabel: INVOICE_STATUS_LABEL[status],
    payable: status === "open",
    settlementTargetUsdcBaseUnits: inv.settlement_target_usdc_base_units,
    instructions: "Choose a token you hold. The merchant receives USDC directly in their wallet. Each invoice can be paid once.",
  };
}

export interface SalesView {
  summary: {
    received_usdc_base_units: string;
    confirmed_payments: number;
    needs_review: number;
    paid_invoices: number;
    underpaid_invoices: number;
    open_invoices: number;
    draft_invoices: number;
    expired_invoices: number;
    cancelled_invoices: number;
  };
  invoices: {
    reference: string;
    description: string;
    amount_minor: string;
    currency_code: Fiat;
    status: InvoiceStatus;
    expires_at: string;
    created_at: string;
    settlement_target_usdc_base_units: string;
    payment_reference: string | null;
    received_usdc_base_units: string | null;
    excess_usdc_base_units: string | null;
  }[];
}

export interface ReceiptView {
  payment: {
    reference: string;
    payment_status: string;
    verification_status: string;
    payer_user_id: string | null;
    recipient_user_id: string | null;
    payer_wallet_address: string;
    recipient_wallet_address: string;
    input_mint: string;
    input_amount_base_units: string | null;
    output_usdc_value: string | null;
    transaction_signature: string | null;
    created_at: string;
    submitted_at: string | null;
    finalized_at: string | null;
    failure_code: string | null;
  };
  payer_username: string | null;
  recipient_username: string | null;
  recipient_business_name: string | null;
  invoice: null | {
    reference: string;
    description: string;
    amount_minor: string;
    currency_code: Fiat;
    status: InvoiceStatus;
    settlement_target_usdc_base_units: string;
    minimum_settlement_usdc_base_units: string;
    consumed_by_this_payment: boolean | null;
    excess_usdc_base_units: string | null;
  };
  payment_request: null | { reference: string; description: string | null };
}

export interface ActivityItem {
  reference: string;
  payment_status: string;
  created_at: string;
  direction: "sent" | "received";
  received_usdc_base_units: string | null;
  input_mint: string;
  input_amount_base_units: string | null;
  invoice_reference: string | null;
  counterparty_username: string | null;
}

/** Client safe request projection. No wallet and no internal ids. */
export interface RequestView {
  reference: string;
  requester: string | null;
  payerUsername: string | null;
  amountMode: "fiat" | "token";
  currency: string;
  amount: string;
  /** The requested token for a token request (the legacy USDC request has none). */
  tokenMint: string | null;
  tokenDecimals: number | null;
  tokenAmountBaseUnits: string | null;
  description: string | null;
  expiresAt: string;
  status: RequestStatus;
}

export function toRequestView(r: PaymentRequestRow, now: number): RequestView {
  const expired = r.status === "pending" && Date.parse(r.expires_at) <= now;
  return {
    reference: r.reference,
    requester: r.requester_username,
    payerUsername: r.payer_username,
    amountMode: r.amount_mode,
    currency: r.currency_code,
    amount: trimDecimal(r.amount_value),
    tokenMint: r.token_mint ?? null,
    tokenDecimals: r.token_decimals ?? null,
    tokenAmountBaseUnits: r.token_amount_base_units ?? null,
    description: r.description,
    expiresAt: r.expires_at,
    status: expired ? "expired" : r.status,
  };
}

/** "12.500000000000000000" to "12.5". Leaves integers and already trimmed values unchanged. */
export function trimDecimal(v: string): string {
  return v.includes(".") ? v.replace(/0+$/, "").replace(/\.$/, "") : v;
}
