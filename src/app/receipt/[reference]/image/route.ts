import { receiptFileResponse } from "@/server/receipt/file";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The receipt as a PNG download. Same access rules as the receipt page. */
export async function GET(request: Request, ctx: { params: Promise<{ reference: string }> }) {
  return receiptFileResponse(request, (await ctx.params).reference, "png");
}
