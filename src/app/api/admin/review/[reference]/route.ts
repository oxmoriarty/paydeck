import { errors, json } from "@/lib/api/respond";
import { referenceSchema } from "@/lib/payments/schemas";
import { adminReviewStore } from "@/server/admin";
import { guardAdminRoute } from "@/server/admin/guard";

export async function GET(request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const guard = await guardAdminRoute(request, ["read", "evidence"]);
  if ("response" in guard) return guard.response;
  const admin = guard.admin;
  const reference = referenceSchema.safeParse((await ctx.params).reference);
  if (!reference.success) return errors.badRequest();
  try {
    const detail = await adminReviewStore().detail(admin.id, reference.data);
    if (!detail) return json({ error: "not_found", message: "Payment not found." }, 404);
    return json(detail);
  } catch {
    return errors.server();
  }
}
