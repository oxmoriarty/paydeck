export type Decision = "approved" | "rejected";

export type DecisionInput = { decision: Decision; explanation: string; evidence: string };

export type DecisionOutcome =
  | { kind: "invalid"; error: string }
  | { kind: "done"; message: { tone: "success" | "info"; text: string }; reload: true }
  | { kind: "error"; error: string };

/** Client side checks that mirror the decision route. The server and SQL function remain the authority. */
export function validateDecision(i: DecisionInput): { ok: true; explanation: string; evidenceRefs: string[] } | { ok: false; error: string } {
  const evidenceRefs = i.evidence.split("\n").map((l) => l.trim()).filter(Boolean);
  if (i.explanation.trim().length < 10) {
    return { ok: false, error: i.decision === "rejected" ? "A rejection reason of at least 10 characters is required." : "An explanation of at least 10 characters is required." };
  }
  if (evidenceRefs.length === 0) return { ok: false, error: "Add at least one evidence reference." };
  return { ok: true, explanation: i.explanation.trim(), evidenceRefs };
}

/** True when the signed in admin is the merchant who made the request. Such requests show no actions. */
export const isOwnRequest = (requestUserId: string, adminId: string) => requestUserId === adminId;

/** Sends one decision and maps the response to what the UI shows. Never throws. */
export async function submitDecision(requestId: string, i: DecisionInput, doFetch: typeof fetch = fetch): Promise<DecisionOutcome> {
  const v = validateDecision(i);
  if (!v.ok) return { kind: "invalid", error: v.error };
  try {
    const res = await doFetch(`/api/admin/wallet-recovery/${encodeURIComponent(requestId)}/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision: i.decision, explanation: v.explanation, evidenceRefs: v.evidenceRefs }),
    });
    if (res.ok) return { kind: "done", message: { tone: "success", text: `Recovery request ${i.decision}.` }, reload: true };
    if (res.status === 409) return { kind: "done", message: { tone: "info", text: "This request changed state and can no longer be reviewed. The list was refreshed." }, reload: true };
    if (res.status === 429) return { kind: "error", error: "Too many requests. Wait a moment and try again." };
    if (res.status === 404) return { kind: "error", error: "Not found or not authorized." };
    return { kind: "error", error: "The decision was not recorded. Check the fields and try again." };
  } catch {
    return { kind: "error", error: "Network error. The decision may not have been recorded. Reload the list to check." };
  }
}
