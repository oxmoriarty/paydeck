import type { DbRpc } from "../payments/store";
import type { ActivityItem, InvoiceRow, PaymentRequestRow, ReceiptView, SalesView } from "./types";

export interface NewInvoice {
  reference: string;
  merchant_user_id: string;
  description: string;
  amount_minor: string;
  currency_code: string;
  settlement_target_usdc_base_units: string;
  minimum_settlement_usdc_base_units: string;
  /** Tolerance in force when the invoice was created, kept for traceability. */
  settlement_tolerance_bps?: number;
  expires_at: string;
}

export interface NewPaymentRequest {
  reference: string;
  requester_user_id: string;
  payer_username: string | null;
  amount_value: string;
  currency_code: string;
  amount_mode: "fiat" | "token";
  description: string | null;
  expires_at: string;
}

export type CancelOutcome = "cancelled" | "in_flight" | "not_cancellable" | "not_found";

/** Thin typed wrapper over the Phase 4 SQL functions. Business rules that must be atomic live in SQL. */
export class InvoiceStore {
  constructor(private rpc: DbRpc) {}

  async createInvoice(input: NewInvoice): Promise<InvoiceRow> {
    return (await this.rpc("create_invoice", { p: input })) as InvoiceRow;
  }
  async getInvoice(reference: string): Promise<InvoiceRow | null> {
    return ((await this.rpc("get_invoice", { p_reference: reference })) as InvoiceRow | null) ?? null;
  }
  async cancelInvoice(reference: string, merchantUserId: string) {
    return (await this.rpc("cancel_invoice", { p_reference: reference, p_merchant: merchantUserId })) as {
      outcome: CancelOutcome;
      invoice?: InvoiceRow;
    };
  }
  async createRequest(input: NewPaymentRequest): Promise<PaymentRequestRow> {
    return (await this.rpc("create_payment_request", { p: input })) as PaymentRequestRow;
  }
  async getRequest(reference: string): Promise<PaymentRequestRow | null> {
    return ((await this.rpc("get_payment_request", { p_reference: reference })) as PaymentRequestRow | null) ?? null;
  }
  async listRequests(userId: string, limit = 50): Promise<PaymentRequestRow[]> {
    return (await this.rpc("list_payment_requests", { p_user: userId, p_limit: limit })) as PaymentRequestRow[];
  }
  async upgradeToMerchant(userId: string, businessName: string) {
    return (await this.rpc("upgrade_to_merchant", { p_user: userId, p_business_name: businessName })) as {
      outcome: "upgraded" | "already_merchant" | "not_found";
    };
  }
  async receipt(reference: string): Promise<ReceiptView | null> {
    return ((await this.rpc("payment_receipt", { p_reference: reference })) as ReceiptView | null) ?? null;
  }
  async activity(userId: string, limit = 50): Promise<ActivityItem[]> {
    return (await this.rpc("list_user_payments", { p_user: userId, p_limit: limit })) as ActivityItem[];
  }
  async sales(merchantUserId: string, limit = 50): Promise<SalesView> {
    return (await this.rpc("merchant_sales", { p_merchant: merchantUserId, p_limit: limit })) as SalesView;
  }
}
