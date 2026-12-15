import "server-only";
import { serverEnv } from "@/lib/env";
import { viewableReceipt } from "@/lib/receipt/access";
import { buildReceipt, receiptFileName } from "@/lib/receipt/model";
import { clientIp, hashIp } from "@/lib/security/ip";
import { checkRateLimits, POLICIES } from "@/lib/security/rate-limit";
import { logError } from "@/lib/log";
import { invoiceStore } from "@/server/invoices";
import { usdcMint } from "@/server/payments";
import { rateLimitStore } from "@/server/services/rate-limit-store";
import { currentUser } from "@/server/services/session";
import { receiptLogoDataUrl } from "./logo";
import { resolveReceiptTokens } from "./tokens";
import { renderReceiptPdf, renderReceiptPng } from "./render";

/** Files are private to whoever may read the receipt, so no shared cache may keep them. */
const PRIVATE = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" } as const;

const notFound = () => new Response("Not found", { status: 404, headers: { ...PRIVATE, "Content-Type": "text/plain; charset=utf-8" } });
const tooMany = () => new Response("Too many requests", { status: 429, headers: { ...PRIVATE, "Content-Type": "text/plain; charset=utf-8", "Retry-After": "60" } });

/**
 * The PNG and PDF of a receipt. The access check is the receipt page's own `viewableReceipt` (a participant, or a guest
 * payment through its unguessable reference), and every other case is the same 404. Rate limited per account or per
 * client address.
 */
export async function receiptFileResponse(request: Request, rawReference: string, format: "png" | "pdf"): Promise<Response> {
  const user = await currentUser();
  const subject = user ? `user:${user.id}` : hashIp(serverEnv().RATE_LIMIT_SECRET, clientIp(request.headers));
  if (!(await checkRateLimits(rateLimitStore(), [{ policy: POLICIES.receiptFile, subject }]))) return tooMany();
  const view = await viewableReceipt(rawReference, user?.id ?? null, (ref) => invoiceStore().receipt(ref));
  if (!view) return notFound();
  try {
    const mint = usdcMint();
    const tokens = await resolveReceiptTokens(view, mint, true);
    const model = buildReceipt({ view, usdcMint: mint, outputToken: tokens.output, inputToken: tokens.input });
    const png = await renderReceiptPng(model, await receiptLogoDataUrl(tokens.logoUrl));
    const body = format === "png" ? png : await renderReceiptPdf(png, model.reference);
    return new Response(body as BodyInit, {
      headers: {
        ...PRIVATE,
        "Content-Type": format === "png" ? "image/png" : "application/pdf",
        "Content-Disposition": `attachment; filename="${receiptFileName(model.reference, format)}"`,
      },
    });
  } catch (e) {
    logError("receipt_file_failure", { format, error: e instanceof Error ? e.message : "unknown" });
    return new Response("The receipt file could not be created.", { status: 500, headers: { ...PRIVATE, "Content-Type": "text/plain; charset=utf-8" } });
  }
}
