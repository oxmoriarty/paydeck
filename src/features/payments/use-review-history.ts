"use client";

import { useCallback, useEffect, useRef } from "react";
import { backButtonAction, historyActionOnReviewChange, isReviewEntry, plainEntryState, popstateAction, reviewEntryState } from "@/lib/payments/review-history";

/**
 * Ties the review screen to one history entry. `reviewing` is true while an unsigned order is on screen. `onLeave` drops the
 * order and returns to the amount step with the inputs kept. Returns the handler for the in-app Back button.
 */
export function useReviewHistory(reviewing: boolean, onLeave: () => void): () => void {
  const reviewingRef = useRef(reviewing);
  const leaveRef = useRef(onLeave);
  useEffect(() => {
    reviewingRef.current = reviewing;
    leaveRef.current = onLeave;
  });

  useEffect(() => {
    const action = historyActionOnReviewChange({ reviewing, entryIsReview: isReviewEntry(window.history.state) });
    if (action === "push") window.history.pushState(reviewEntryState(window.history.state), "");
    else if (action === "clean") window.history.replaceState(plainEntryState(window.history.state), "");
  }, [reviewing]);

  useEffect(() => {
    function onPop(e: PopStateEvent) {
      const action = popstateAction({ reviewing: reviewingRef.current, entryIsReview: isReviewEntry(e.state) });
      if (action === "leave_review") leaveRef.current();
      else if (action === "clean") window.history.replaceState(plainEntryState(window.history.state), "");
    }
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  return useCallback(() => {
    if (backButtonAction({ entryIsReview: isReviewEntry(window.history.state) }) === "history_back") window.history.back();
    else leaveRef.current();
  }, []);
}
