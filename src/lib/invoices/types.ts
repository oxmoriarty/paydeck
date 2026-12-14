import type { Fiat } from "../market/fx";

export const INVOICE_STATUSES = ["draft", "open", "processing", "paid", "underpaid", "expired", "cancelled"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

/** Spec names for the stored status codes. */
export const INVOICE_STATUS_LABEL: Record<InvoiceStatus, string> = {
  draft: "Draft",
  open: "Awaiting Payment",
  processing: "Processing",
  paid: "Paid",
  underpaid: "Underpaid",
  expired: "Expired",
  cancelled: "Cancelled",
};

/**
 * The single definition of allowed invoice status changes. The database enforces the same map
 * (invoice_transition_allowed, trigger invoices_transition_guard); a test compares them.
 * Paid, Underpaid, Expired and Cancelled are final. An Underpaid invoice never accepts another payment.
 */
export const INVOICE_TRANSITIONS: Record<InvoiceStatus, readonly InvoiceStatus[]> = {
  draft: ["open", "cancelled"],
  open: ["processing", "expired", "cancelled", "paid", "underpaid"],
  processing: ["open", "expired", "paid", "underpaid"],
  paid: [],
  underpaid: [],
  expired: [],
  cancelled: [],
};

export function invoiceTransitionAllowed(from: InvoiceStatus, to: InvoiceStatus): boolean {
  return INVOICE_TRANSITIONS[from].includes(to);
}

export const INVOICE_EXPIRY_SECONDS = { "15m": 900, "1h": 3600, "24h": 86400 } as const;
export type InvoiceExpiry = keyof typeof INVOICE_EXPIRY_SECONDS;
export const DEFAULT_INVOICE_EXPIRY: InvoiceExpiry = "15m";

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
  /** minimumAcceptableUSDC = ceil(target * (10000 - bps) / 10000). Below this the invoice settles as Underpaid. */
  minimumAcceptableUsdcBaseUnits: string;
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
    minimumAcceptableUsdcBaseUnits: inv.minimum_settlement_usdc_base_units,
    instructions: "Choose a token you hold. The merchant receives USDC directly in their wallet. Each invoice can be paid once.",
  };
}

export interface SalesView {
  summary: {
    received_usdc_base_units: string;
    confirmed_payments: number;
    /** Confirmed Send as is payments, which are not in received_usdc_base_units. Missing before the embedded wallets migration. */
    sent_as_is_payments?: number;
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
    output_mint: string;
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
}

export interface ActivityItem {
  reference: string;
  payment_status: string;
  created_at: string;
  direction: "sent" | "received";
  /** In the token named by output_mint (USDC when the field is missing). Base units of that token for Send as is. */
  received_usdc_base_units: string | null;
  output_mint?: string | null;
  output_symbol?: string | null;
  output_decimals?: number | null;
  input_mint: string;
  input_amount_base_units: string | null;
  invoice_reference: string | null;
  counterparty_username: string | null;
  /** The other side's wallet (address only). Absent before migration 20261231040000 is applied. */
  counterparty_address?: string | null;
  /** The paying token's identity saved with the payment. Absent before the migration, null for older payments. */
  input_symbol?: string | null;
  input_name?: string | null;
  input_decimals?: number | null;
}
