import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");
const component = read("src/components/data-attribution.tsx");
const uses = (src: string) => (src.match(/<DataAttribution\b/g) ?? []).length;

describe("CoinGecko attribution component", () => {
  it("uses the official logo, unmodified and decorative", () => {
    expect(component).toContain('src="/brand/coingecko.svg"');
    expect(component).toContain('alt=""');
    expect(component).toContain("width={16}");
  });
  it("links to the CoinGecko API page with UTM, in a new tab, with rel", () => {
    expect(component).toContain('"https://www.coingecko.com/en/api/?utm_source=paydeck&utm_medium=referral"');
    expect(component).toContain('target="_blank"');
    expect(component).toContain('rel="noopener noreferrer"');
  });
  it("uses the wording the guide lists for price and on-chain data", () => {
    expect(component).toContain('"Powered by CoinGecko API"');
  });
  it("has a 44px tap target through padding", () => {
    expect(component).toContain("py-3.5");
  });
  it("has no partnership or endorsement wording in the component or the pages", () => {
    for (const f of [component, read("src/app/page.tsx"), read("src/features/tokens/token-selector.tsx")]) {
      expect(f).not.toMatch(/\b(partner|partnership|endorse|endorsed|official data|recommends)/i);
    }
  });
  it("is never a copy: no other file spells the attribution text", () => {
    expect(read("src/features/tokens/token-selector.tsx")).not.toContain("Values from CoinGecko");
    expect(read("src/features/payments/checkout.tsx")).not.toContain("CoinGecko rates");
  });
  it("has no em dash", () => {
    expect(component).not.toContain("\u2014");
  });
});

describe("where the attribution appears", () => {
  it.each([
    "src/features/home/home-top.tsx",
    "src/app/app/tokens/page.tsx",
    "src/app/app/activity/page.tsx",
    "src/features/sales/sales-list.tsx",
    "src/app/receipt/[reference]/page.tsx",
    "src/app/receipt/[reference]/view/page.tsx",
  ])("%s renders it once", (file) => {
    expect(uses(read(file))).toBe(1);
  });
  it("the landing page renders it twice: in the hero and in the footer", () => {
    expect(uses(read("src/app/page.tsx"))).toBe(2);
  });
  it("the Pay token selector renders it once per variant", () => {
    expect(uses(read("src/features/tokens/token-selector.tsx"))).toBe(2);
  });
  it("the receipt details page shows it only with the estimate", () => {
    expect(read("src/app/receipt/[reference]/page.tsx")).toContain("{about && <DataAttribution />}");
  });
  it("the activity page shows it only when there are rows", () => {
    expect(read("src/app/app/activity/page.tsx")).toContain("items.length > 0 && <DataAttribution />");
  });
  it("the PNG receipt has a text only line when a logo is drawn", () => {
    const src = read("src/server/receipt/render.tsx");
    expect(src).toContain('RECEIPT_ATTRIBUTION = "Powered by CoinGecko API"');
    expect(src).toContain("logoDataUrl && <div");
  });
  it.each([
    "src/app/login/page.tsx",
    "src/app/signup/page.tsx",
    "src/app/app/settings/page.tsx",
    "src/app/app/receive/page.tsx",
    "src/app/app/deposit/page.tsx",
    "src/app/app/invoices/page.tsx",
    "src/app/app/page.tsx",
    "src/app/app/sales/page.tsx",
    "src/app/app/tokens/page.tsx".replace("tokens/page", "pay/page"),
  ])("%s does not render it itself", (file) => {
    expect(uses(read(file))).toBe(0);
  });
});
