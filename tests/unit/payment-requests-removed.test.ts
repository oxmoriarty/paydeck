import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_INVOICE_EXPIRY,
  INVOICE_EXPIRY_SECONDS,
  INVOICE_STATUSES,
  INVOICE_STATUS_LABEL,
  INVOICE_TRANSITIONS,
  invoiceTransitionAllowed,
  toPublicInvoice,
  type InvoiceRow,
} from "@/lib/invoices/types";
import { PAYMENT_STATUSES } from "@/lib/payments/types";
import { createInvoiceSchema } from "@/lib/payments/schemas";
import { minimumFor } from "@/lib/invoices/settlement";

const root = path.resolve(__dirname, "../..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next" || name.startsWith(".")) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

describe("standalone Payment Requests are gone", () => {
  it("the removed routes, pages and components no longer exist", () => {
    for (const p of [
      "src/app/api/payment-requests",
      "src/app/app/requests",
      "src/features/requests",
      "src/features/payments/request-checkout.tsx",
      "src/lib/invoices/token-request.ts",
    ]) {
      expect(existsSync(path.join(root, p)), p).toBe(false);
    }
  });

  it("no active source, script or env file refers to payment request routes, tables or types", () => {
    const pattern = /payment[-_ ]?requests?|paymentRequest|createPaymentRequest|\/app\/requests|\breq_[A-Za-z0-9]/i;
    const files = [...walk(path.join(root, "src")), ...walk(path.join(root, "scripts")), path.join(root, ".env.example")].filter((f) => /\.(ts|tsx|mjs|js|json|example)$/.test(f));
    const hits = files.filter((f) => pattern.test(readFileSync(f, "utf8"))).map((f) => path.relative(root, f));
    expect(hits).toEqual([]);
  });

  it("only the drop migration and historical migrations mention the request schema", () => {
    const dir = path.join(root, "supabase/migrations");
    const mentioning = readdirSync(dir).filter((f) => /payment_request/i.test(readFileSync(path.join(dir, f), "utf8")));
    for (const f of mentioning) expect(f.slice(0, 14) <= "20261229000000", f).toBe(true);
    const drop = readdirSync(dir).find((f) => f.endsWith("_remove_payment_requests.sql"));
    expect(drop).toBe("20261229000000_remove_payment_requests.sql");
  });

  it("the order schema accepts only a recipient or an invoice target", async () => {
    const { orderRequestSchema } = await import("@/lib/payments/schemas");
    const base = { inputMint: "So11111111111111111111111111111111111111112", inputAmountBaseUnits: "1000", idempotencyKey: "key-12345678" };
    expect(orderRequestSchema.safeParse({ ...base, paymentRequestReference: "req_abcdefghijklmnopqrstu" }).success).toBe(false);
    expect(orderRequestSchema.safeParse({ ...base, invoiceReference: "inv_abcdefghijklmnopqrstu" }).success).toBe(true);
  });
});

describe("consolidated invoice and payment status model", () => {
  it("has exactly the agreed invoice and payment statuses, with spec labels", () => {
    expect([...INVOICE_STATUSES]).toEqual(["draft", "open", "processing", "paid", "underpaid", "expired", "cancelled"]);
    expect(Object.values(INVOICE_STATUS_LABEL)).toEqual(["Draft", "Awaiting Payment", "Processing", "Paid", "Underpaid", "Expired", "Cancelled"]);
    expect([...PAYMENT_STATUSES]).toEqual(["initiated", "awaiting_signature", "submitted", "confirming", "confirmed", "failed", "expired", "requires_review"]);
  });

  it("final invoice states have no way out and Underpaid can never be topped up", () => {
    for (const s of ["paid", "underpaid", "expired", "cancelled"] as const) expect(INVOICE_TRANSITIONS[s]).toEqual([]);
    expect(invoiceTransitionAllowed("underpaid", "open")).toBe(false);
    expect(invoiceTransitionAllowed("underpaid", "paid")).toBe(false);
    expect(invoiceTransitionAllowed("draft", "paid")).toBe(false);
    expect(invoiceTransitionAllowed("draft", "open")).toBe(true);
    expect(invoiceTransitionAllowed("processing", "open")).toBe(true);
    expect(invoiceTransitionAllowed("processing", "cancelled")).toBe(false);
  });

  it("offers 15 minute, 1 hour and 24 hour expiry with 15 minutes as the default", () => {
    expect(INVOICE_EXPIRY_SECONDS).toEqual({ "15m": 900, "1h": 3600, "24h": 86400 });
    expect(DEFAULT_INVOICE_EXPIRY).toBe("15m");
    const base = { description: "x", amount: "5.00", currency: "USD" };
    for (const expiry of ["15m", "1h", "24h"]) expect(createInvoiceSchema.safeParse({ ...base, expiry }).success).toBe(true);
    for (const expiry of ["7d", "30m", "", "1H"]) expect(createInvoiceSchema.safeParse({ ...base, expiry }).success, expiry).toBe(false);
    expect(createInvoiceSchema.safeParse(base).success).toBe(true);
  });

  it("exposes both the nominal and the minimum acceptable amount, with the minimum rounded up", () => {
    expect(minimumFor(1_000_001n, 50)).toBe(995_001n);
    const inv: InvoiceRow = {
      id: "i", reference: "inv_x", merchant_user_id: "m", description: "d", amount_minor: "100", currency_code: "USD",
      settlement_target_usdc_base_units: "1000001", minimum_settlement_usdc_base_units: "995001", status: "open",
      expires_at: new Date(Date.now() + 60_000).toISOString(), consumed_by_payment_id: null, created_at: "",
      merchant_username: null, business_name: "Shop", merchant_wallet: "W",
    };
    expect(toPublicInvoice(inv, Date.now())).toMatchObject({ settlementTargetUsdcBaseUnits: "1000001", minimumAcceptableUsdcBaseUnits: "995001", statusLabel: "Awaiting Payment" });
  });
});
