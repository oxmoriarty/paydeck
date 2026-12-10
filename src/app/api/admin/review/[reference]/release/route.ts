import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { releaseFailedInvoice, releaseSchema } from "@/lib/admin/review";
import { logError } from "@/lib/log";
import { referenceSchema } from "@/lib/payments/schemas";
import { adminReviewStore } from "@/server/admin";
import { guardAdminRoute } from "@/server/admin/guard";
import { paymentDeps, PaymentsNotConfigured } from "@/server/payments";

/**
 * Releases an invoice held by a payment whose transaction the backend itself proved failed on chain.
 * Admins cannot mark anything Paid here. RPC problems never count as a failure.
 */
export async function POST(request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const guard = await guardAdminRoute(request, ["modify", "release"]);
  if ("response" in guard) return guard.response;
  const admin = guard.admin;
  if (!sameOrigin(request, serverEnv().NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const reference = referenceSchema.safeParse((await ctx.params).reference);
  const input = releaseSchema.safeParse(await request.json().catch(() => null));
  if (!reference.success || !input.success) return errors.badRequest();
  try {
    const r = await releaseFailedInvoice(adminReviewStore(), paymentDeps().rpc, admin.id, reference.data, input.data);
    if (!r.ok) return json({ error: r.error, message: r.message }, r.status);
    return json({ ok: true, outcome: r.outcome, invoiceStatus: r.invoiceStatus });
  } catch (e) {
    if (e instanceof PaymentsNotConfigured) return json({ error: "not_configured", message: "Payments are not available yet." }, 503);
    logError("admin_release_failure", { name: e instanceof Error ? e.name : "unknown" });
    return errors.server();
  }
}
