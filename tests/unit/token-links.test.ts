import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tokenPageLink } from "@/lib/market/token-links";

const read = (f: string) => readFileSync(path.resolve(__dirname, "../..", f), "utf8");
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const UTM = "?utm_source=paydeck&utm_medium=referral";

describe("tokenPageLink", () => {
  it("links to CoinGecko with a valid coin id", () => {
    const l = tokenPageLink("bonk", BONK, "BONK");
    expect(l?.provider).toBe("coingecko");
    expect(l?.href).toBe(`https://www.coingecko.com/en/coins/bonk${UTM}`);
    expect(l?.label).toBe("View BONK on CoinGecko");
    expect(tokenPageLink("usd-coin", BONK, null)?.href).toContain("/coins/usd-coin?");
  });
  it("falls back to GeckoTerminal without a coin id", () => {
    for (const id of [null, undefined, ""]) {
      const l = tokenPageLink(id, BONK, "BONK");
      expect(l?.provider).toBe("geckoterminal");
      expect(l?.href).toBe(`https://www.geckoterminal.com/solana/tokens/${BONK}${UTM}`);
      expect(l?.label).toBe("View BONK on GeckoTerminal");
    }
  });
  it("rejects unsafe coin ids and falls back to GeckoTerminal", () => {
    for (const id of ["Bonk", "bo nk", "bonk/../x", "bonk?x=1", "-bonk", "bonk-", "bo--nk", "https://evil.example", "bonk#", "../x", "a".repeat(101)]) {
      expect(tokenPageLink(id, BONK, "BONK")?.provider).toBe("geckoterminal");
    }
  });
  it("returns null when neither id nor mint is valid", () => {
    for (const mint of ["", "not-a-mint", "0OIl" + "1".repeat(40), BONK + "/x", "../etc", "1".repeat(31)]) {
      expect(tokenPageLink(null, mint, "X")).toBeNull();
      expect(tokenPageLink("Bad Id", mint, "X")).toBeNull();
    }
  });
  it("uses a generic label when the symbol is missing", () => {
    expect(tokenPageLink("bonk", BONK, null)?.label).toBe("View token on CoinGecko");
  });
});

describe("search row markup", () => {
  const src = read("src/features/tokens/token-selector.tsx");
  const searchStart = src.indexOf('aria-label="Search results"');
  const listStart = src.indexOf("const listBlock");
  const searchPart = src.slice(searchStart, src.indexOf("const noteBlock"));
  it("renders the link only in search rows", () => {
    expect(src.match(/<TokenPageLink/g)?.length).toBe(1);
    expect(src.indexOf("<TokenPageLink")).toBeGreaterThan(searchStart);
    expect(src.indexOf("<TokenPageLink")).toBeLessThan(listStart);
  });
  it("keeps the link outside the selectable button", () => {
    const btnOpen = searchPart.indexOf("<button\n");
    const btnClose = searchPart.indexOf("</button>", btnOpen);
    const link = searchPart.indexOf("<TokenPageLink");
    expect(btnOpen).toBeGreaterThan(-1);
    expect(link).toBeGreaterThan(btnClose);
    expect(searchPart.slice(btnOpen, btnClose)).not.toContain("TokenPageLink");
  });
  it("opens in a new tab safely, stops propagation, and has a 44px target", () => {
    const c = read("src/features/tokens/token-page-link.tsx");
    expect(c).toContain('target="_blank"');
    expect(c).toContain('rel="noopener noreferrer"');
    expect(c).toContain("e.stopPropagation()");
    expect(c).toContain("min-h-11");
    expect(c).toContain("min-w-11");
    expect(c).toContain("aria-label");
  });
  it("ships the official logo files and does not hotlink", () => {
    expect(read("public/brand/coingecko.svg")).toContain("<svg");
    expect(read("public/brand/geckoterminal.svg")).toContain("<svg");
    expect(read("src/lib/market/token-links.ts")).toContain('logoSrc: "/brand/');
  });
});
