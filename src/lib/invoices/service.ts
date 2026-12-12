import { randomBytes } from "node:crypto";
import { FxUnavailableError, type Fiat, type UsdRates, FIAT } from "../market/fx";
import { parseMinor } from "./currency";
import { computeSettlement } from "./settlement";
import type { InvoiceStore } from "./store";
import {
  DEFAULT_INVOICE_EXPIRY,
  INVOICE_EXPIRY_SECONDS,
  type InvoiceExpiry,
  type InvoiceRow,
} from "./types";

export type Failure = { ok: false; status: number; error: string; message: string; reasons?: { code: string; message: string }[] };
const fail = (status: number, error: string, message: string, reasons?: Failure["reasons"]): Failure => ({ ok: false, status, error, message, reasons });

export interface InvoiceDeps {
  store: InvoiceStore;
  fx: { usdRates(): Promise<UsdRates> };
  toleranceBps: number;
  now?: () => number;
}
const nowOf = (d: { now?: () => number }) => (d.now ? d.now() : Date.now());

export const newInvoiceReference = () => `inv_${randomBytes(18).toString("base64url")}`;

export interface CreateInvoiceInput {
  merchantUserId: string;
  accountType: "personal" | "merchant";
  description: string;
  /** Major units, for example "12.50". */
  amount: string;
  currency: Fiat;
  expiry?: InvoiceExpiry;
  /** Save as Draft. A draft is private, never payable, and does not expire until it is published. */
  draft?: boolean;
}

/** Merchant only. The settlement target and minimum are computed here, never accepted from the client. */
export async function createInvoice(deps: InvoiceDeps, input: CreateInvoiceInput): Promise<{ ok: true; invoice: InvoiceRow } | Failure> {
  if (input.accountType !== "merchant") return fail(403, "merchant_only", "Only merchant accounts can create invoices.");
  if (!FIAT.includes(input.currency)) return fail(422, "unsupported_currency", "Choose NGN, USD or EUR.");
  const minor = parseMinor(input.amount, input.currency);
  if (minor === null) return fail(422, "invalid_amount", "Enter a valid amount.");
  const expiry = input.expiry ?? DEFAULT_INVOICE_EXPIRY;
  const seconds = INVOICE_EXPIRY_SECONDS[expiry];
  if (!seconds) return fail(422, "invalid_expiry", "Choose 15 minutes, 1 hour or 24 hours.");

  let settlement;
  try {
    const now = nowOf(deps);
    settlement = computeSettlement(minor, input.currency, await deps.fx.usdRates(), now, deps.toleranceBps);
  } catch (e) {
    if (e instanceof FxUnavailableError) return fail(503, "rates_unavailable", "Exchange rates are unavailable right now. Try again shortly.");
    if (e instanceof RangeError) return fail(422, "invalid_amount", "This amount is too small or too large.");
    throw e;
  }
  const invoice = await deps.store.createInvoice({
    reference: newInvoiceReference(),
    merchant_user_id: input.merchantUserId,
    description: input.description,
    amount_minor: minor.toString(),
    currency_code: input.currency,
    settlement_target_usdc_base_units: settlement.targetUsdcBaseUnits.toString(),
    minimum_settlement_usdc_base_units: settlement.minimumUsdcBaseUnits.toString(),
    settlement_tolerance_bps: settlement.toleranceBps,
    expires_at: new Date(nowOf(deps) + seconds * 1000).toISOString(),
    expiry_seconds: seconds,
    status: input.draft ? "draft" : "open",
  });
  return { ok: true, invoice };
}

/**
 * Explicit publish: Draft to Awaiting Payment. Required fields are validated, the settlement target and
 * minimum are recomputed from fresh rates, and the expiry window starts now (the draft never expired).
 */
export async function publishInvoice(
  deps: InvoiceDeps,
  input: { merchantUserId: string; reference: string },
): Promise<{ ok: true; invoice: InvoiceRow } | Failure> {
  const inv = await deps.store.getInvoice(input.reference);
  if (!inv || inv.merchant_user_id !== input.merchantUserId) return fail(404, "not_found", "Invoice not found.");
  if (inv.status !== "draft") return fail(409, "not_draft", "Only a draft invoice can be published.");
  if (!inv.description.trim()) return fail(422, "description_required", "Add a description before publishing.");
  if (!inv.merchant_wallet) return fail(422, "wallet_required", "Link a wallet to your account before publishing.");
  const minor = BigInt(inv.amount_minor);
  if (minor <= 0n) return fail(422, "invalid_amount", "Enter a valid amount.");
  const seconds = inv.expiry_seconds ?? INVOICE_EXPIRY_SECONDS[DEFAULT_INVOICE_EXPIRY];

  let settlement;
  try {
    settlement = computeSettlement(minor, inv.currency_code, await deps.fx.usdRates(), nowOf(deps), deps.toleranceBps);
  } catch (e) {
    if (e instanceof FxUnavailableError) return fail(503, "rates_unavailable", "Exchange rates are unavailable right now. Try again shortly.");
    if (e instanceof RangeError) return fail(422, "invalid_amount", "This amount is too small or too large.");
    throw e;
  }
  const r = await deps.store.publishInvoice(inv.reference, input.merchantUserId, {
    settlement_target_usdc_base_units: settlement.targetUsdcBaseUnits.toString(),
    minimum_settlement_usdc_base_units: settlement.minimumUsdcBaseUnits.toString(),
    settlement_tolerance_bps: settlement.toleranceBps,
    expires_at: new Date(nowOf(deps) + seconds * 1000).toISOString(),
  });
  if (r.outcome === "published" && r.invoice) return { ok: true, invoice: r.invoice };
  if (r.outcome === "not_found") return fail(404, "not_found", "Invoice not found.");
  if (r.outcome === "not_draft") return fail(409, "not_draft", "Only a draft invoice can be published.");
  if (r.outcome === "missing_wallet") return fail(422, "wallet_required", "Link a wallet to your account before publishing.");
  return fail(422, "invalid_invoice", "This draft is missing required details.");
}
