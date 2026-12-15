import { describe, expect, it } from "vitest";
import type { ReceiptView } from "@/lib/invoices/types";
import { buildReceipt, KIND_LABEL, receiptKind, receiptStatus, solscanTxUrl, truncateMiddle } from "@/lib/receipt/model";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOL = "So11111111111111111111111111111111111111112";
const ADDR_A = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const ADDR_B = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
const SIG = "5".repeat(88);

function view(over: { payment?: Partial<ReceiptView["payment"]>; invoice?: Partial<NonNullable<ReceiptView["invoice"]>> | null } & Omit<Partial<ReceiptView>, "payment" | "invoice"> = {}): ReceiptView {
  const { payment, invoice, ...rest } = over;
  return {
    payment: {
      reference: "pay_" + "a".repeat(24),
      payment_status: "confirmed",
      verification_status: "verified",
      payer_user_id: "u1",
      recipient_user_id: "u2",
      payer_wallet_address: ADDR_A,
      recipient_wallet_address: ADDR_B,
      input_mint: USDC,
      input_amount_base_units: "12400000",
      output_usdc_value: "12400000",
      output_mint: USDC,
      transaction_signature: SIG,
      created_at: "2026-10-26T06:00:00Z",
      submitted_at: "2026-10-26T06:01:00Z",
      finalized_at: "2026-10-26T06:03:00Z",
      failure_code: null,
      ...payment,
    },
    payer_username: "ada",
    recipient_username: "shop",
    recipient_business_name: null,
    invoice:
      invoice === null || invoice === undefined && !("invoice" in over)
        ? null
        : {
            reference: "inv_" + "b".repeat(24),
            description: "Website work",
            amount_minor: "1240000",
            currency_code: "NGN",
            status: "paid",
            settlement_target_usdc_base_units: "12400000",
            minimum_settlement_usdc_base_units: "12300000",
            consumed_by_this_payment: true,
            excess_usdc_base_units: null,
            ...invoice,
          },
    ...rest,
  };
}
const labels = (rows: { label: string }[]) => rows.map((r) => r.label);
const build = (v: ReceiptView, extra: Partial<Parameters<typeof buildReceipt>[0]> = {}) => buildReceipt({ view: v, usdcMint: USDC, ...extra });

describe("receipt kind and type label", () => {
  it("detects the four kinds from the stored data", () => {
    expect(receiptKind(view(), USDC)).toBe("payment");
    expect(receiptKind(view({ invoice: {} }), USDC)).toBe("invoice");
    expect(receiptKind(view({ invoice: {}, payment: { payer_user_id: null } }), USDC)).toBe("guest_invoice");
    expect(receiptKind(view({ payment: { output_mint: SOL, input_mint: SOL } }), USDC)).toBe("sent_as_is");
  });
  it("uses short labels", () => {
    expect(KIND_LABEL).toEqual({ payment: "Payment", invoice: "Invoice payment", guest_invoice: "Invoice payment", sent_as_is: "Send as is" });
  });
});

describe("receipt status", () => {
  const status = (s: string, v = "verified", inv?: string) => receiptStatus(view({ payment: { payment_status: s, verification_status: v }, invoice: inv ? { status: inv as never } : null }));
  it("maps payment states", () => {
    expect(status("confirmed")).toEqual({ label: "Successful", tone: "success" });
    expect(status("submitted", "unverified").label).toBe("Pending");
    expect(status("confirming", "unverified").label).toBe("Pending");
    expect(status("failed", "unverified").label).toBe("Failed");
    expect(status("expired", "unverified").label).toBe("Expired");
    expect(status("requires_review", "unverified").label).toBe("Needs review");
    expect(status("confirmed", "unverified").label).toBe("Pending");
  });
  it("shows Underpaid for an underpaid invoice only once confirmed", () => {
    expect(status("confirmed", "verified", "underpaid")).toEqual({ label: "Underpaid", tone: "warn" });
    expect(status("failed", "unverified", "underpaid").label).toBe("Failed");
  });
});

describe("rows per kind", () => {
  it("normal payment by username", () => {
    const m = build(view());
    expect(m.amount).toBe("12.40 USDC");
    expect(labels(m.details)).toEqual(["From", "To", "Received", "Date", "Reference", "Transaction"]);
    expect(m.details[0]).toMatchObject({ value: "@ada" });
    expect(m.details[0].copy).toBeUndefined();
    expect(m.notice).toBeNull();
    expect(labels(m.file)).toEqual(["Type", "Sent by", "Sent to", "Recipient wallet", "Amount received", "Status", "Reference", "Transaction"]);
  });
  it("normal payment to an address shows a short address with copy", () => {
    const m = build(view({ recipient_username: null }));
    expect(m.details[1]).toMatchObject({ label: "To", value: "7vfC...voxs", copy: ADDR_B });
  });
  it("a business name wins over the username", () => {
    expect(build(view({ recipient_business_name: "Shop Ltd" })).details[1].value).toBe("Shop Ltd");
  });
  it("converted payment shows Paid with, from stored details", () => {
    const m = build(view({ payment: { input_mint: SOL, input_amount_base_units: "500000000" } }), { inputToken: { symbol: "SOL", decimals: 9 } });
    expect(m.details.find((r) => r.label === "Paid with")?.value).toBe("0.5 SOL");
    expect(m.file.find((r) => r.label === "Paid with")?.value).toBe("0.5 SOL");
  });
  it("converted payment with unknown decimals shows only the symbol, never an invented amount", () => {
    const m = build(view({ payment: { input_mint: SOL, input_amount_base_units: "500000000" } }), { inputToken: { symbol: "SOL", decimals: null } });
    expect(m.details.find((r) => r.label === "Paid with")?.value).toBe("SOL");
  });
  it("invoice payment shows the invoice amount as the main amount and the received USDC as a row", () => {
    const m = build(view({ invoice: {} }));
    expect(m.amount).toContain("12,400.00");
    expect(m.details.find((r) => r.label === "Received")?.value).toBe("12.40 USDC");
    expect(labels(m.details)).toEqual(["From", "To", "Received", "Invoice", "Invoice number", "Invoice amount", "Date", "Reference", "Transaction"]);
    expect(labels(m.file)).toContain("Invoice");
  });
  it("underpaid invoice leads with the amount received and a short notice", () => {
    const m = build(view({ payment: { output_usdc_value: "9000000" }, invoice: { status: "underpaid" } }));
    expect(m.status.label).toBe("Underpaid");
    expect(m.amount).toBe("9.00 USDC");
    expect(m.notice).toBe("Received, but the invoice is still unpaid.");
  });
  it("overpaid invoice shows the extra received", () => {
    const m = build(view({ payment: { output_usdc_value: "13000000" }, invoice: { excess_usdc_base_units: "600000" } }));
    expect(m.details.find((r) => r.label === "Extra received")?.value).toBe("0.60 USDC");
  });
  it("no extra row when the excess is zero", () => {
    expect(labels(build(view({ invoice: { excess_usdc_base_units: "0" } })).details)).not.toContain("Extra received");
  });
  it("Send as is shows the exact token and the not refundable notice", () => {
    const m = build(view({ payment: { output_mint: SOL, input_mint: SOL, output_usdc_value: "1500000000", input_amount_base_units: "1500000000" } }), { outputToken: { symbol: "SOL", decimals: 9 } });
    expect(m.amount).toBe("1.5 SOL");
    expect(m.notice).toBe("Received as SOL. Not refundable in Paydeck.");
    expect(labels(m.details)).not.toContain("Paid with");
    expect(m.token.symbol).toBe("SOL");
  });
  it("guest invoice payment shows the payer as a guest wallet with the short address", () => {
    const m = build(view({ invoice: {}, payment: { payer_user_id: null }, payer_username: null }));
    expect(m.details[0]).toMatchObject({ label: "From", value: "Guest wallet 9xQe...VFin" });
    expect(m.typeLabel).toBe("Invoice payment");
  });
  it("a pending payment shows no received amount", () => {
    const m = build(view({ payment: { payment_status: "confirming", verification_status: "unverified", output_usdc_value: null, finalized_at: null, transaction_signature: null } }));
    expect(m.amount).toBeNull();
    expect(labels(m.details)).toEqual(["From", "To", "Date", "Reference"]);
    expect(m.solscanUrl).toBeNull();
    expect(m.status.label).toBe("Pending");
  });
  it("shows no network fee row, because the receipt data has no stored fee", () => {
    expect(labels(build(view()).details)).not.toContain("Network fee");
  });
  it("uses finalized, then submitted, then created time", () => {
    expect(build(view()).iso).toBe("2026-10-26T06:03:00Z");
    expect(build(view({ payment: { finalized_at: null } })).iso).toBe("2026-10-26T06:01:00Z");
    expect(build(view({ payment: { finalized_at: null, submitted_at: null } })).iso).toBe("2026-10-26T06:00:00Z");
  });
});

describe("Solscan link", () => {
  it("is mainnet by default and adds the cluster only for devnet", () => {
    expect(solscanTxUrl("abc")).toBe("https://solscan.io/tx/abc");
    expect(solscanTxUrl("abc", true)).toBe("https://solscan.io/tx/abc?cluster=devnet");
    expect(build(view()).solscanUrl).toBe(`https://solscan.io/tx/${SIG}`);
  });
  it("truncates long values in the middle", () => {
    expect(truncateMiddle(SIG, 4, 4)).toBe("5555...5555");
    expect(truncateMiddle("short")).toBe("short");
  });
});

describe("no fields Paydeck does not have", () => {
  it("has no bank, account, session, narration or report text on any kind", () => {
    const models = [
      build(view()),
      build(view({ invoice: {} })),
      build(view({ invoice: {}, payment: { payer_user_id: null } })),
      build(view({ payment: { output_mint: SOL, input_mint: SOL } }), { outputToken: { symbol: "SOL", decimals: 9 } }),
    ];
    for (const m of models) {
      const text = JSON.stringify([m.details, m.file, m.notice, m.typeLabel]).toLowerCase();
      expect(text).not.toMatch(/bank|account number|session|narration|report|—/);
    }
  });
});
