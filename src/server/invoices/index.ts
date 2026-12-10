import "server-only";
import { InvoiceStore } from "@/lib/invoices/store";
import { parseToleranceBps } from "@/lib/invoices/settlement";
import type { InvoiceDeps } from "@/lib/invoices/service";
import type { Directory, DirectoryEntry, TargetDeps } from "@/lib/payments/targets";
import { serverEnv } from "@/lib/env";
import { adminClient } from "@/lib/supabase/admin";
import { marketService } from "@/server/market";
import { paymentDeps, supabaseRpc } from "@/server/payments";

export function invoiceStore(): InvoiceStore {
  return new InvoiceStore(supabaseRpc);
}

/**
 * D-06 is unresolved. The tolerance defaults to the most conservative value (0 bps, minimum equals
 * target) and can be raised with INVOICE_SETTLEMENT_TOLERANCE_BPS (0 to 100) once approved.
 */
export function invoiceDeps(): InvoiceDeps {
  let toleranceBps = 0;
  try {
    toleranceBps = parseToleranceBps(process.env.INVOICE_SETTLEMENT_TOLERANCE_BPS);
  } catch {
    // Misconfiguration must never loosen the rule. Fall back to the strictest value.
    toleranceBps = 0;
  }
  return { store: invoiceStore(), fx: marketService(), toleranceBps };
}

async function entryFor(column: "username_normalized" | "id", value: string): Promise<DirectoryEntry | null> {
  const db = adminClient();
  const { data: profile } = await db
    .from("profiles")
    .select("id, username, display_name, account_type")
    .eq(column, value)
    .maybeSingle();
  if (!profile) return null;
  const userId = profile.id as string;
  const [{ data: wallet }, { data: merchant }] = await Promise.all([
    db.from("wallets").select("address").eq("user_id", userId).maybeSingle(),
    db.from("merchant_profiles").select("business_name").eq("user_id", userId).maybeSingle(),
  ]);
  return {
    userId,
    username: profile.username as string,
    displayName: (profile.display_name as string | null) ?? null,
    accountType: profile.account_type as "personal" | "merchant",
    businessName: (merchant?.business_name as string | undefined) ?? null,
    wallet: (wallet?.address as string | undefined) ?? null,
  };
}

export const directory: Directory = {
  byUsername: (normalized) => entryFor("username_normalized", normalized),
  byUserId: (userId) => entryFor("id", userId),
};

export function targetDeps(): TargetDeps {
  return { payments: paymentDeps(), invoices: invoiceDeps(), directory, secret: serverEnv().RATE_LIMIT_SECRET };
}
