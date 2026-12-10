import { errors, json } from "@/lib/api/respond";
import { toRequestView } from "@/lib/invoices/types";
import { requestReferenceSchema } from "@/lib/payments/schemas";
import { normalizeUsername } from "@/lib/validation/username";
import { directory, invoiceStore } from "@/server/invoices";
import { currentUser } from "@/server/services/session";

/** The requester and the addressed payer (or any signed in user for an open link request). */
export async function GET(_request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  const reference = requestReferenceSchema.safeParse((await ctx.params).reference);
  if (!reference.success) return json({ error: "not_found", message: "Request not found." }, 404);
  const req = await invoiceStore().getRequest(reference.data);
  if (!req) return json({ error: "not_found", message: "Request not found." }, 404);
  if (req.requester_user_id !== user.id && req.payer_username) {
    const me = await directory.byUserId(user.id);
    if (!me || normalizeUsername(me.username) !== normalizeUsername(req.payer_username)) {
      return json({ error: "not_found", message: "Request not found." }, 404);
    }
  }
  return json({ request: toRequestView(req, Date.now()) });
}
