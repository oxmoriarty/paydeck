import type { Failure, InvoiceDeps } from "../invoices/service";
import type { InvoiceRow } from "../invoices/types";
import { normalizeUsername } from "../validation/username";
import { issueRecipientReference, verifyRecipientReference } from "./recipient-ref";
import { createOrder, type OrderCreated, type PaymentDeps } from "./service";

/** Account directory. Production reads Supabase with the service role. Tests use PGlite. */
export interface DirectoryEntry {
  userId: string;
  username: string;
  displayName: string | null;
  accountType: "personal" | "merchant";
  businessName: string | null;
  /** The verified wallet. Null when the account has none, which makes it unable to receive. */
  wallet: string | null;
}

export interface Directory {
  byUsername(normalized: string): Promise<DirectoryEntry | null>;
  byUserId(userId: string): Promise<DirectoryEntry | null>;
}

export interface TargetDeps {
  payments: PaymentDeps;
  invoices: InvoiceDeps;
  directory: Directory;
  /** Server secret the recipient reference key is derived from. */
  secret: string;
  now?: () => number;
}

const nowOf = (d: Pick<TargetDeps, "now">) => (d.now ? d.now() : Date.now());
const fail = (status: number, error: string, message: string): Failure => ({ ok: false, status, error, message });

/** Same response for unknown, wallet less and own accounts, so the endpoint reveals nothing extra. */
const RECIPIENT_UNAVAILABLE = () => fail(404, "recipient_unavailable", "That recipient cannot receive payments.");

export interface ResolvedRecipient {
  reference: string;
  username: string;
  displayName: string | null;
  accountType: "personal" | "merchant";
  businessName: string | null;
  expiresInSeconds: number;
}

/** Signed in payers only (the route enforces it). Returns safe display data and a server issued reference, never a wallet. */
export async function resolveRecipient(
  deps: Pick<TargetDeps, "directory" | "secret" | "now">,
  payerUserId: string,
  username: string,
): Promise<{ ok: true; recipient: ResolvedRecipient } | Failure> {
  const entry = await deps.directory.byUsername(normalizeUsername(username));
  if (!entry || !entry.wallet || entry.userId === payerUserId) return RECIPIENT_UNAVAILABLE();
  return {
    ok: true,
    recipient: {
      reference: issueRecipientReference(deps.secret, entry.userId, nowOf(deps)),
      username: entry.username,
      displayName: entry.displayName,
      accountType: entry.accountType,
      businessName: entry.accountType === "merchant" ? entry.businessName : null,
      expiresInSeconds: 600,
    },
  };
}

export type OrderTarget =
  | { kind: "recipient"; reference: string }
  | { kind: "invoice"; reference: string };

export interface TargetOrderInput {
  /**
   * A signed in payer. Guests never reach this function: guest invoice checkout is a separate
   * USDC only direct transfer (see guest-invoice.ts) and has no swap path.
   */
  payer: { userId: string | null; wallet: string };
  target: OrderTarget;
  inputMint: string;
  /** Required for a username payment. Ignored for an invoice: the server calculates the input. */
  inputAmountBaseUnits?: bigint;
  idempotencyKey: string;
}

const INVOICE_MESSAGES: Record<string, string> = {
  expired: "This invoice has expired.",
  cancelled: "This invoice was cancelled.",
  paid: "This invoice is already paid.",
  underpaid: "This invoice was already paid with a transaction that came in below the minimum. It cannot be paid again.",
  processing: "A payment for this invoice is already being processed.",
  draft: "This invoice is not ready to be paid.",
};

/**
 * Resolves the destination from trusted server data and creates the order. The recipient wallet is
 * read again here: from the snapshot on an invoice, from the directory for a username payment. Nothing the client sends can choose a wallet.
 */
export async function createTargetOrder(deps: TargetDeps, input: TargetOrderInput): Promise<OrderCreated | Failure> {
  const base = { inputMint: input.inputMint, inputAmountBaseUnits: input.inputAmountBaseUnits, idempotencyKey: input.idempotencyKey };
  const now = nowOf(deps);
  // Every swap order needs an account. Guests use createGuestInvoiceOrder (USDC direct transfer only).
  if (input.payer.userId === null) return fail(401, "unauthorized", "Sign in to continue.");
  const payerUserId = input.payer.userId;

  if (input.target.kind === "invoice") {
    const inv: InvoiceRow | null = await deps.invoices.store.getInvoice(input.target.reference);
    // A draft is private. Its existence is not revealed to the payer.
    if (!inv || !inv.merchant_wallet || inv.status === "draft") return fail(404, "invoice_not_found", "Invoice not found.");
    if (inv.status !== "open" || Date.parse(inv.expires_at) <= now) {
      return fail(409, "invoice_unavailable", INVOICE_MESSAGES[inv.status === "open" ? "expired" : inv.status] ?? "This invoice cannot be paid.");
    }
    return createOrder(deps.payments, {
      ...base,
      payer: input.payer,
      recipient: { userId: inv.merchant_user_id, wallet: inv.merchant_wallet },
      invoiceId: inv.id,
      requirement: {
        targetUsdcBaseUnits: BigInt(inv.settlement_target_usdc_base_units),
        minimumUsdcBaseUnits: BigInt(inv.minimum_settlement_usdc_base_units),
      },
    });
  }

  const verified = verifyRecipientReference(deps.secret, input.target.reference, now);
  if (!verified) return fail(422, "recipient_reference_invalid", "This recipient link expired. Look up the username again.");
  const entry = await deps.directory.byUserId(verified.userId);
  if (!entry || !entry.wallet) return RECIPIENT_UNAVAILABLE();
  return createOrder(deps.payments, { ...base, payer: { userId: payerUserId, wallet: input.payer.wallet }, recipient: { userId: entry.userId, wallet: entry.wallet } });
}
