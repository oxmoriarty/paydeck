/**
 * Step and history rules for the review screen of Pay and invoice checkout. Pure, so they can be unit tested without a DOM.
 *
 * The recipient step, the amount and token step and the review step are all component state on one URL. Entering the review
 * step pushes one history entry marked with REVIEW_MARK. The phone or browser back button then pops that entry, which returns
 * to the amount step with the typed values kept. The order is always discarded when review is left: an unsigned order is never
 * reused, and "Review payment" builds a fresh one.
 */

export const REVIEW_MARK = "pdReview";

/** True when a history state object is a review entry pushed by this feature. */
export function isReviewEntry(state: unknown): boolean {
  return typeof state === "object" && state !== null && (state as Record<string, unknown>)[REVIEW_MARK] === true;
}

/** History state to push for the review step. Keeps the existing state (the Next.js router keys) and adds the mark. */
export function reviewEntryState(current: unknown): Record<string, unknown> {
  const base = typeof current === "object" && current !== null ? (current as Record<string, unknown>) : {};
  return { ...base, [REVIEW_MARK]: true };
}

/** The same state without the mark. Used to turn a review entry into a plain entry. */
export function plainEntryState(current: unknown): Record<string, unknown> {
  const { [REVIEW_MARK]: _removed, ...rest } = typeof current === "object" && current !== null ? (current as Record<string, unknown>) : {};
  void _removed;
  return rest;
}

/**
 * What to do when the review step turns on or off (an unsigned order is on screen, or it no longer is).
 * - Review turns on and the current entry is not already a review entry: push one.
 * - Review turns off while the current entry is still marked (a successful Send, an ended session, a new order error):
 *   replace it with a plain entry so the back button can never land on a review entry again.
 */
export function historyActionOnReviewChange(input: { reviewing: boolean; entryIsReview: boolean }): "push" | "clean" | "none" {
  if (input.reviewing) return input.entryIsReview ? "none" : "push";
  return input.entryIsReview ? "clean" : "none";
}

/**
 * What to do on popstate (phone or browser back or forward). `entryIsReview` describes the entry that was arrived at.
 * - Reviewing and the entry arrived at is not a review entry (back): leave review, discard the order, keep all inputs.
 * - Not reviewing and the entry arrived at is a review entry (forward onto a stale entry, or back from a finished payment
 *   onto one): show the amount step and turn the entry plain. The old order is never restored and nothing is resubmitted.
 */
export function popstateAction(input: { reviewing: boolean; entryIsReview: boolean }): "leave_review" | "clean" | "none" {
  if (input.reviewing && !input.entryIsReview) return "leave_review";
  if (!input.reviewing && input.entryIsReview) return "clean";
  return "none";
}

/**
 * The in-app Back button. When the review entry was pushed it goes through history.back() so the history stays in step with
 * the screen. Without a pushed entry (pushState unavailable) it leaves review directly. Never a page load.
 */
export function backButtonAction(input: { entryIsReview: boolean }): "history_back" | "leave_review" {
  return input.entryIsReview ? "history_back" : "leave_review";
}
