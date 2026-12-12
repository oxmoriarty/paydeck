/** Framework-free helpers for the token list. */
export const TOP_VISIBLE = 50;
export const TOKENS_NOT_SHOWN_NOTE = "Some tokens aren't shown. Search by token address to find them.";

/** How many ranked rows to render: the top 50 until "show more" is pressed. */
export function visibleTokenCount(total: number, showAll: boolean): number {
  return showAll ? total : Math.min(total, TOP_VISIBLE);
}
