/** Maps the reset state endpoint to what Settings shows. Pure, so the state mapping is unit tested without a browser. */
export type ResetState = { available: boolean; completed?: boolean; pending?: { completesAt: string; requestedAt: string } | null } | null;

export type ResetView = "hidden" | "idle" | "waiting" | "completed";

export function resetView(s: ResetState, checkEnabled: boolean): ResetView {
  if (!s || !s.available) return "hidden";
  if (s.pending) return "waiting";
  if (s.completed) return "completed";
  return checkEnabled ? "idle" : "hidden";
}

/** Completion time in the viewer's locale, or an empty string for an invalid value. */
export function formatCompletion(iso: string, locale?: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
}

