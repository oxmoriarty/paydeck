import { DataAttribution } from "@/components/data-attribution";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { BrandImage } from "@/components/brand-logo";
import { LocalTime, ShareButtons } from "@/features/receipt/receipt-client";
import { TokenLogo } from "@/features/tokens/token-logo";
import { viewableReceipt } from "@/lib/receipt/access";
import { buildReceipt } from "@/lib/receipt/model";
import { zigzagPoints } from "@/lib/receipt/zigzag";
import { invoiceStore } from "@/server/invoices";
import { usdcMint } from "@/server/payments";
import { resolveReceiptTokens } from "@/server/receipt/tokens";
import { currentUser } from "@/server/services/session";

export const metadata: Metadata = { title: "Receipt", robots: { index: false } };
export const dynamic = "force-dynamic";

const TONE_TEXT = { success: "text-lime-700", pending: "text-sky-700", warn: "text-amber-700", danger: "text-red-700" } as const;
const PAPER = "#fafaf7";

/** The shareable paper receipt: the same rows as the PNG and the PDF, with no estimates. */
export default async function ReceiptViewPage({ params }: { params: Promise<{ reference: string }> }) {
  const reference = (await params).reference;
  const user = await currentUser();
  const view = await viewableReceipt(reference, user?.id ?? null, (ref) => invoiceStore().receipt(ref));
  if (!view) notFound();
  const mint = usdcMint();
  const tokens = await resolveReceiptTokens(view, mint, true);
  const model = buildReceipt({ view, usdcMint: mint, outputToken: tokens.output, inputToken: tokens.input });
  return (
    <main className="mx-auto w-full max-w-[480px] space-y-5 px-4 py-4 pb-10">
      <div className="flex items-center">
        <div className="w-11">
          <Link href={`/receipt/${model.reference}`} aria-label="Back to transaction details" className="press -ml-2 inline-flex size-11 items-center justify-center rounded-full hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            <ArrowLeft className="size-5" aria-hidden />
          </Link>
        </div>
        <h1 className="flex-1 text-center text-base font-semibold">Receipt</h1>
        <div className="w-11" />
      </div>
      <article aria-label="Receipt" className="text-zinc-950">
        <div className="overflow-hidden rounded-t-2xl" style={{ background: PAPER }}>
          <div className="h-2 bg-[linear-gradient(90deg,#b6ff2e,#38bdf8)]" aria-hidden />
          <div className="px-6 pb-4 pt-6">
            <div className="flex items-center justify-between">
              {/* The logo has white letters, so it sits on a charcoal chip on the light paper. */}
              <span className="inline-flex items-center rounded-lg bg-bg px-3 py-2">
                <BrandImage className="h-5" />
              </span>
              <span className="inline-flex items-center gap-2 text-sm font-bold">
                <TokenLogo symbol={model.token.symbol} imageUrl={tokens.logoUrl} size={24} className="bg-zinc-200" />
                {model.token.symbol}
              </span>
            </div>
            <div className="py-8 text-center">
              {model.amount && <p className="break-words text-3xl font-bold tabular-nums">{model.amount}</p>}
              <p className="mt-2 min-h-5 text-sm text-zinc-500">
                <LocalTime iso={model.iso} />
              </p>
              <p className={`mt-2 text-sm font-semibold ${TONE_TEXT[model.status.tone]}`}>{model.status.label}</p>
            </div>
            <dl>
              {model.file.map((row) => (
                <div key={row.id} className="border-t-2 border-dashed border-zinc-300 py-3">
                  <dt className="text-xs text-zinc-500">{row.label}</dt>
                  <dd className="mt-0.5 break-all text-sm font-semibold">{row.value}</dd>
                </div>
              ))}
            </dl>
            {tokens.logoUrl && <DataAttribution className="pb-1 pt-1" color="text-zinc-500" />}
          </div>
        </div>
        <svg className="block h-3 w-full" viewBox="0 0 400 12" preserveAspectRatio="none" aria-hidden>
          <polygon points={zigzagPoints(400, 12, 12)} fill={PAPER} />
        </svg>
      </article>
      <ShareButtons reference={model.reference} />
    </main>
  );
}
