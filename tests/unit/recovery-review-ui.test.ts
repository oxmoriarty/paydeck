import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { isOwnRequest, submitDecision, validateDecision } from "@/features/admin/recovery-decision";
import { HistoryList, RecoveryRow } from "@/features/admin/recovery-review";

const good = { decision: "approved" as const, explanation: "Verified by video call.", evidence: "ticket-1\n\n  ticket-2  " };
const respond = (status: number) => vi.fn(async () => new Response("{}", { status })) as unknown as typeof fetch;

const row = (own: boolean) =>
  renderToStaticMarkup(
    createElement(RecoveryRow, {
      r: { id: "r1", user_id: "u1", username: "shop", business_name: "Shop", old_address: "OLD", new_address: "NEW", requested_at: "2026-12-01T10:00:00Z", completes_at: "2026-12-03T10:00:00Z", merchant_review_state: "pending" },
      own,
      onDone: () => {},
    }),
  );

describe("recovery review UI logic", () => {
  it("locks own requests: no approve or reject actions are rendered", () => {
    expect(isOwnRequest("u1", "u1")).toBe(true);
    expect(isOwnRequest("u1", "admin")).toBe(false);
    const own = row(true);
    expect(own).toContain("This is your own request");
    expect(own).not.toContain("Approve");
    expect(own).not.toContain("Reject");
    const other = row(false);
    expect(other).toContain("Approve");
    expect(other).toContain("Reject");
  });

  it("validates explanation length and evidence before any request", async () => {
    expect(validateDecision({ ...good, explanation: "short" })).toMatchObject({ ok: false });
    expect(validateDecision({ ...good, decision: "rejected", explanation: "short" })).toMatchObject({ ok: false, error: expect.stringContaining("rejection reason") });
    expect(validateDecision({ ...good, evidence: " \n " })).toEqual({ ok: false, error: "Add at least one evidence reference." });
    expect(validateDecision(good)).toEqual({ ok: true, explanation: "Verified by video call.", evidenceRefs: ["ticket-1", "ticket-2"] });
    const f = respond(200);
    expect(await submitDecision("r1", { ...good, explanation: "x" }, f)).toMatchObject({ kind: "invalid" });
    expect(f).not.toHaveBeenCalled();
  });

  it("posts the decision to the encoded route and reports success", async () => {
    const f = respond(200);
    const out = await submitDecision("a/b", good, f);
    expect(out).toMatchObject({ kind: "done", reload: true, message: { tone: "success" } });
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/admin/wallet-recovery/a%2Fb/decision");
    expect(JSON.parse(String(init.body))).toEqual({ decision: "approved", explanation: "Verified by video call.", evidenceRefs: ["ticket-1", "ticket-2"] });
  });

  it("maps 409 to a refresh, 429 and 404 to errors, other statuses and network failures to a safe error", async () => {
    expect(await submitDecision("r1", good, respond(409))).toMatchObject({ kind: "done", reload: true, message: { tone: "info" } });
    expect(await submitDecision("r1", good, respond(429))).toMatchObject({ kind: "error", error: expect.stringContaining("Too many") });
    expect(await submitDecision("r1", good, respond(404))).toMatchObject({ kind: "error", error: expect.stringContaining("Not found") });
    expect(await submitDecision("r1", good, respond(500))).toMatchObject({ kind: "error", error: expect.stringContaining("not recorded") });
    const net = vi.fn(async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect(await submitDecision("r1", good, net)).toMatchObject({ kind: "error", error: expect.stringContaining("may not have been recorded") });
  });

  it("renders the history empty state and a badge per state", () => {
    expect(renderToStaticMarkup(createElement(HistoryList, { items: [] }))).toContain("No recent merchant recovery requests");
    const item = (state: string) => ({ id: state, user_id: "u", username: "n", business_name: null, new_address: "N", requested_at: "2026-12-01T10:00:00Z", completes_at: "2026-12-03T10:00:00Z", state, completed_at: null, cancelled_at: null, reviewed_at: null });
    const html = renderToStaticMarkup(createElement(HistoryList, { items: ["pending_review", "awaiting_cooldown", "rejected", "completed", "cancelled"].map(item) }));
    for (const s of ["pending_review", "awaiting_cooldown", "rejected", "completed", "cancelled"]) expect(html).toContain(`data-state="${s}"`);
  });
});
