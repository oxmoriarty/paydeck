import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");
const page = read("src/app/page.tsx");
const mock = read("src/features/landing/mockups.tsx");
const css = read("src/app/globals.css");

describe("landing page", () => {
  it("has the sections and anchors", () => {
    for (const t of ["Pay anyone by username.", "They get USDC.", "Simple by design.", "Four steps. That", "Built to be trusted with your money.", "Your first payment is a minute away."]) {
      expect(page).toContain(t);
    }
    expect(page).toContain('id="how-it-works"');
    expect(page).toContain('id="security"');
    expect(page).toContain('href="#how-it-works"');
    expect(page.match(/<h1/g)).toHaveLength(1);
  });
  it("links the calls to action to signup and login", () => {
    expect(page).toContain('href="/signup"');
    expect(page).toContain('href="/login"');
    expect(page).toContain("Log in");
  });
  it("makes no claims Paydeck cannot back and has no Terms or Privacy links", () => {
    const all = `${page}\n${mock}`;
    expect(all).not.toMatch(/Face ID|AES|blocklist|\bArc\b|Zendapp|Terms|Privacy/i);
    expect(page).not.toMatch(/\u2014/);
  });
  it("has no scanner or camera code", () => {
    expect(page).not.toMatch(/QrScanner|qr-scanner|getUserMedia|mediaDevices|<video/);
  });
  it("drops the invoice hint line and shows the attribution in the hero", () => {
    expect(page).not.toContain("Paying an invoice?");
    expect(page).toContain("Share a link or a QR code. Paydeck users pay with any eligible token. Guests pay in USDC.");
    expect(page).not.toContain("Payers check out as a guest");
    const hero = page.slice(page.indexOf("<h1"), page.indexOf("<HeroMockup"));
    expect(hero).toContain("<DataAttribution />");
  });
  it("keeps the descenders of the gradient headline visible", () => {
    expect(page).toContain('<span className="lp-gradient-text block">They get USDC.</span>');
    const rule = css.slice(css.indexOf(".lp-gradient-text {"), css.indexOf(".lp-gradient-bg"));
    expect(rule).toContain("padding-bottom: 0.15em");
    expect(rule).toContain("margin-bottom: -0.15em");
  });
  it("switches landing motion off for reduced motion", () => {
    const block = css.slice(css.indexOf("Landing page."));
    expect(block).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*\.lp-float[\s\S]*animation: none/);
  });
});
