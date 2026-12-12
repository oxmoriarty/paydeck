import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultUsdcToken } from "@/lib/payments/amount-box";
import { safeTokenImageUrl } from "@/lib/market/token-image";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const LOGO = "https://coin-images.coingecko.com/coins/images/6319/large/usdc.png?1696506694";

describe("default USDC pill token", () => {
  it("uses the server fetched CoinGecko logo when the wallet holds no USDC", () => {
    const t = defaultUsdcToken(USDC, undefined, LOGO);
    expect(t).toMatchObject({ mint: USDC, symbol: "USDC", imageUrl: LOGO, spendableBaseUnits: "0", spendableText: "0" });
  });
  it("prefers the portfolio row logo and balance when the wallet holds USDC", () => {
    const row = { imageUrl: "https://assets.coingecko.com/row.png", spendableBaseUnits: "5000000", spendableText: "5" };
    expect(defaultUsdcToken(USDC, row, LOGO)).toMatchObject({ imageUrl: row.imageUrl, spendableBaseUnits: "5000000" });
  });
  it("falls back to the server logo when the row has none, and to null when neither exists", () => {
    const row = { imageUrl: null, spendableBaseUnits: "1", spendableText: "0.000001" };
    expect(defaultUsdcToken(USDC, row, LOGO).imageUrl).toBe(LOGO);
    expect(defaultUsdcToken(USDC, undefined, null).imageUrl).toBeNull();
    expect(defaultUsdcToken(USDC, undefined, undefined).imageUrl).toBeNull();
  });
});

describe("token image URL filter", () => {
  it("keeps the documented CoinGecko logo URL shape", () => {
    expect(safeTokenImageUrl(LOGO)).toBe(LOGO);
  });
  it("treats the missing.png placeholder as unavailable", () => {
    expect(safeTokenImageUrl("https://assets.coingecko.com/coins/images/missing.png")).toBeNull();
    expect(safeTokenImageUrl("https://assets.geckoterminal.com/missing.png?1")).toBeNull();
  });
  it("drops non https, unlisted hosts and empty values", () => {
    expect(safeTokenImageUrl("http://coin-images.coingecko.com/a.png")).toBeNull();
    expect(safeTokenImageUrl("https://example.com/usdc.png")).toBeNull();
    expect(safeTokenImageUrl(null)).toBeNull();
    expect(safeTokenImageUrl("")).toBeNull();
  });
});

describe("logo rendering (source checks)", () => {
  const logo = read("src/features/tokens/token-logo.tsx");
  it("falls back to the letter on image load error", () => {
    expect(logo).toContain("onError");
    expect(logo).toContain('(symbol ?? "?").slice(0, 1)');
  });
  it("the pill and both modal lists use the shared TokenLogo", () => {
    expect(read("src/features/payments/amount-box.tsx")).toContain("<TokenLogo");
    const sel = read("src/features/tokens/token-selector.tsx");
    expect(sel.match(/<TokenLogo/g)?.length).toBe(2);
    expect(sel).not.toContain("<img");
  });
  it("the choose handler carries the selected token's imageUrl into the pill", () => {
    expect(read("src/features/tokens/token-selector.tsx")).toMatch(/imageUrl: t\.imageUrl/);
  });
  it("the checkout and guest pill get the USDC logo from the server", () => {
    expect(read("src/features/payments/checkout.tsx")).toContain("defaultUsdcToken(config.usdcMint, usdcRow, config.usdcImageUrl)");
    expect(read("src/features/payments/guest-invoice-checkout.tsx")).toContain("imageUrl: usdcImageUrl");
    expect(read("src/app/app/pay/page.tsx")).toContain("usdcLogoUrl(usdcMint())");
    expect(read("src/app/i/[reference]/page.tsx")).toContain("usdcLogoUrl(usdcMint())");
  });
});
