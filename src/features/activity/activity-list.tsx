"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useSyncExternalStore } from "react";
import { CopyAddressButton } from "@/features/activity/copy-address-button";
import { dateColumn, groupRows, type ActivityRowView, type LogoView, type Tone } from "@/features/activity/logic";
import { TokenLogo } from "@/features/tokens/token-logo";
import { nowMs } from "@/lib/format/now";

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const subscribe = () => () => {};
/** False on the server and on the first client render, true after. Dates wait for it so the browser's own time zone is used without a mismatch. */
const useMounted = () =>
  useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );

const AMOUNT_TONE: Record<Tone, string> = { in: "text-primary", out: "text-fg", muted: "text-muted" };

function Logos({ row }: { row: ActivityRowView }) {
  if (row.routeLogos) {
    const [a, b]: [LogoView, LogoView] = row.routeLogos;
    return (
      <span className="relative flex size-10 shrink-0 items-center" aria-hidden>
        <TokenLogo symbol={a.symbol} imageUrl={a.imageUrl} className="absolute left-0 top-0 ring-2 ring-surface" />
        <TokenLogo symbol={b.symbol} imageUrl={b.imageUrl} className="absolute bottom-0 right-0 ring-2 ring-surface" />
      </span>
    );
  }
  return (
    <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-white/[0.06]" aria-hidden>
      <TokenLogo symbol={row.logo.symbol} imageUrl={row.logo.imageUrl} />
    </span>
  );
}

function Skeleton() {
  return (
    <ul role="status" aria-label="Loading activity" className="space-y-3 py-2">
      {[0, 1, 2, 3].map((i) => (
        <li key={i} className="flex min-h-10 items-center gap-3">
          <span className="size-8 animate-pulse rounded-full bg-white/10" />
          <span className="h-4 w-40 animate-pulse rounded bg-white/10" />
        </li>
      ))}
    </ul>
  );
}

export function ActivityList({ rows }: { rows: ActivityRowView[] }) {
  const mounted = useMounted();
  const now = mounted ? nowMs() : 0;
  const when = (iso: string) => (mounted ? dateColumn(iso, now) : "");
  const groups = mounted ? groupRows(rows, now) : [];
  const empty = rows.length === 0;

  return (
    <div className="space-y-4">
      <div className="flex items-center md:hidden">
        <Link href="/app" aria-label="Back to Home" className={`press -ml-2 inline-flex size-11 items-center justify-center rounded-full text-fg hover:bg-surface ${FOCUS}`}>
          <ArrowLeft className="size-5" aria-hidden />
        </Link>
        <p className="flex-1 text-center text-base font-semibold">Activity</p>
        <span className="size-11" aria-hidden />
      </div>

      <section aria-label="Transactions" className="rounded-2xl border border-border bg-surface p-4 md:p-5">
        <h2 className="hidden text-lg font-semibold md:block">Transactions</h2>

        {empty ? (
          <p className="mt-2 text-sm text-muted">No activity yet.</p>
        ) : !mounted ? (
          <Skeleton />
        ) : (
          <>
            {/* Desktop table */}
            <table className="mt-3 hidden w-full text-sm md:table">
              <caption className="sr-only">Transactions</caption>
              <thead>
                <tr className="border-b border-border text-left text-xs uppercase tracking-wider text-muted">
                  <th scope="col" className="w-24 py-2 pr-3 font-medium">Date</th>
                  <th scope="col" className="w-28 py-2 pr-3 font-medium">Type</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Details</th>
                  <th scope="col" className="py-2 text-right font-medium">Result</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.reference} className="group relative border-b border-border/50 last:border-0 hover:bg-white/[0.04] focus-within:bg-white/[0.04]">
                    <td className="h-12 pr-3 tabular-nums text-muted">
                      <Link href={`/receipt/${r.reference}`} className={`static before:absolute before:inset-0 ${FOCUS}`}>
                        {when(r.createdAt)}
                      </Link>
                    </td>
                    <td className="pr-3">
                      <span className="block font-medium">{r.type}</span>
                      {r.statusLabel && <span className="block text-xs text-muted">{r.statusLabel}</span>}
                    </td>
                    <td className="pr-3">
                      <span className="flex items-center gap-1">
                        <span>{r.details}</span>
                        {r.copyAddress && <CopyAddressButton address={r.copyAddress} />}
                      </span>
                      {r.route && <span className="block text-xs text-muted">{r.route}</span>}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">
                      <span className="inline-flex items-center justify-end gap-2">
                        <span className="text-right">
                          <span className={`block font-medium ${AMOUNT_TONE[r.tone]}`}>{r.amount}</span>
                          {r.secondary && <span className="block text-xs text-muted">{r.secondary}</span>}
                        </span>
                        <TokenLogo symbol={r.logo.symbol} imageUrl={r.logo.imageUrl} size={24} />
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* Phone list */}
            <div className="space-y-4 md:hidden">
              {groups.map((g) => (
                <div key={g.label}>
                  <h2 className="py-2 text-xs font-medium uppercase tracking-wider text-muted">{g.label}</h2>
                  <ul className="divide-y divide-border/50">
                    {g.rows.map((r) => (
                      <li key={r.reference} className="relative">
                        <Link href={`/receipt/${r.reference}`} className={`flex min-h-16 items-center gap-3 py-2 ${r.copyAddress ? "before:absolute before:inset-0" : ""} ${FOCUS}`}>
                          <Logos row={r} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-semibold">{r.type}</span>
                            <span className="block truncate text-xs text-muted">{r.route ?? (r.copyAddress ? null : r.details)}</span>
                            {r.statusLabel && <span className="block text-xs text-muted">{r.statusLabel}</span>}
                          </span>
                          <span className="shrink-0 text-right text-sm tabular-nums">
                            <span className={`block font-medium ${AMOUNT_TONE[r.tone]}`}>{r.amount}</span>
                            {r.secondary && <span className="block text-xs text-muted">{r.secondary}</span>}
                          </span>
                        </Link>
                        {r.copyAddress && (
                          <span className="pointer-events-none relative flex items-center gap-1 pb-2 pl-[52px] text-xs text-muted">
                            <span className="truncate">{r.details}</span>
                            <CopyAddressButton address={r.copyAddress} />
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
