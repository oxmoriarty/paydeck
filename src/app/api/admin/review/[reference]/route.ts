import { errors, json } from "@/lib/api/respond";
import { referenceSchema } from "@/lib/payments/schemas";
import { adminReviewStore, adminUser } from "@/server/admin";

export async function GET(_request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const admin = await adminUser();
  if (!admin) return json({ error: "not_found", message: "Not found." }, 404);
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
