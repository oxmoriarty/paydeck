import { describe, expect, it } from "vitest";
import { TOKENS_NOT_SHOWN_NOTE, visibleTokenCount } from "@/features/tokens/visible";

describe("token list visibility", () => {
  it("shows the top 50 until show more", () => {
    expect(visibleTokenCount(120, false)).toBe(50);
    expect(visibleTokenCount(120, true)).toBe(120);
    expect(visibleTokenCount(7, false)).toBe(7);
  });
  it("uses the exact note", () => {
    expect(TOKENS_NOT_SHOWN_NOTE).toBe("Some tokens aren't shown. Search by token address to find them.");
  });
});
