import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  backButtonAction,
  historyActionOnReviewChange,
  isReviewEntry,
  plainEntryState,
  popstateAction,
  reviewEntryState,
} from "@/lib/payments/review-history";

const read = (f: string) => readFileSync(path.resolve(__dirname, "../..", f), "utf8");

/** A tiny model of the history stack plus the component, driven only by the pure functions. */
function model() {
  const stack: Record<string, unknown>[] = [{ __NA: true }];
  let idx = 0;
  const ui = { reviewing: false, order: null as string | null, recipient: "alice", amount: "25", token: "SOL", gets: "send_as_is" };
  const sync = () => {
    const action = historyActionOnReviewChange({ reviewing: ui.reviewing, entryIsReview: isReviewEntry(stack[idx]) });
    if (action === "push") {
      stack.splice(idx + 1);
      stack.push(reviewEntryState(stack[idx]));
      idx++;
    } else if (action === "clean") stack[idx] = plainEntryState(stack[idx]);
  };
  const leave = () => {
    ui.reviewing = false;
    ui.order = null;
  };
  const pop = (to: number) => {
    idx = to;
    const a = popstateAction({ reviewing: ui.reviewing, entryIsReview: isReviewEntry(stack[idx]) });
    if (a === "leave_review") leave();
    else if (a === "clean") stack[idx] = plainEntryState(stack[idx]);
    sync();
  };
  return {
    stack,
    ui,
    get idx() {
      return idx;
    },
    review() {
      ui.order = "order-1";
      ui.reviewing = true;
      sync();
    },
    appBack() {
      if (backButtonAction({ entryIsReview: isReviewEntry(stack[idx]) }) === "history_back") pop(idx - 1);
      else {
        leave();
        sync();
      }
    },
    phoneBack: () => pop(idx - 1),
    forward: () => pop(idx + 1),
    sent() {
      ui.reviewing = false;
      sync();
    },
  };
}

describe("review history rules", () => {
  it("entering review pushes one marked entry that keeps the router state", () => {
    const m = model();
    m.review();
    expect(m.stack).toHaveLength(2);
    expect(isReviewEntry(m.stack[1])).toBe(true);
    expect(m.stack[1]).toMatchObject({ __NA: true });
    expect(isReviewEntry(m.stack[0])).toBe(false);
  });
  it("in-app Back keeps recipient, amount, token and Recipient gets, and drops the order", () => {
    const m = model();
    m.review();
    m.appBack();
    expect(m.ui).toMatchObject({ reviewing: false, order: null, recipient: "alice", amount: "25", token: "SOL", gets: "send_as_is" });
    expect(m.idx).toBe(0);
  });
  it("phone back does the same as the in-app Back", () => {
    const m = model();
    m.review();
    m.phoneBack();
    expect(m.ui).toMatchObject({ reviewing: false, order: null, recipient: "alice", amount: "25", token: "SOL", gets: "send_as_is" });
    expect(m.idx).toBe(0);
  });
  it("forward onto the old review entry does not restore the order and a fresh review works", () => {
    const m = model();
    m.review();
    m.phoneBack();
    m.forward();
    expect(m.ui.reviewing).toBe(false);
    expect(m.ui.order).toBeNull();
    expect(isReviewEntry(m.stack[m.idx])).toBe(false);
    m.review();
    expect(m.ui.reviewing).toBe(true);
    expect(m.ui.order).toBe("order-1");
    m.phoneBack();
    expect(m.ui.order).toBeNull();
    expect(m.ui.reviewing).toBe(false);
  });
  it("after a successful Send the entry is plain, so back cannot return to a review that could submit again", () => {
    const m = model();
    m.review();
    m.sent();
    expect(isReviewEntry(m.stack[m.idx])).toBe(false);
    expect(m.stack.some((s, i) => i === m.idx && isReviewEntry(s))).toBe(false);
    m.phoneBack();
    expect(m.ui.reviewing).toBe(false);
    m.forward();
    expect(m.ui.reviewing).toBe(false);
  });
  it("back from the amount step is left to the browser", () => {
    expect(popstateAction({ reviewing: false, entryIsReview: false })).toBe("none");
    expect(historyActionOnReviewChange({ reviewing: false, entryIsReview: false })).toBe("none");
  });
  it("Back without a pushed entry leaves review directly instead of changing the page", () => {
    expect(backButtonAction({ entryIsReview: false })).toBe("leave_review");
    expect(backButtonAction({ entryIsReview: true })).toBe("history_back");
  });
  it("state helpers tolerate null", () => {
    expect(reviewEntryState(null)).toEqual({ pdReview: true });
    expect(plainEntryState(null)).toEqual({});
    expect(isReviewEntry(null)).toBe(false);
  });
});

describe("review Back wiring", () => {
  it("both checkouts use the history hook, and Back is not a full page link", () => {
    for (const f of ["src/features/payments/checkout.tsx", "src/features/payments/guest-invoice-checkout.tsx"]) {
      const s = read(f);
      expect(s).toContain("useReviewHistory(");
      expect(s).toContain("onClick={goBack}");
      expect(s).not.toMatch(/<a [^>]*>\s*Back\s*<\/a>/);
      expect(s).not.toContain("location.href");
    }
  });
  it("the hook pushes state and listens for popstate", () => {
    const s = read("src/features/payments/use-review-history.ts");
    expect(s).toContain("history.pushState");
    expect(s).toContain('addEventListener("popstate"');
  });
});
