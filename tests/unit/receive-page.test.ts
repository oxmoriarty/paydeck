import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pageTitle } from "@/features/shell/nav";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");
const page = read("src/app/app/receive/page.tsx");
const card = read("src/features/account/receive-card.tsx");
const qr = read("src/server/qr.ts");

describe("Receive page", () => {
  it("encodes the username link, never the wallet address", () => {
    expect(page).toContain("appUrl(`/u/${state.username}`)");
    expect(page).toContain("qrDataUrl(link");
    expect(page).not.toMatch(/walletAddress/);
    expect(card).not.toMatch(/walletAddress|address/i);
  });

  it("uses error correction level H for the center badge", () => {
    expect(page).toContain('errorCorrectionLevel: "H"');
    expect(qr).toContain('opts.errorCorrectionLevel ?? "M"');
  });

  it("has a small center badge with the Paydeck mark and a descriptive alt", () => {
    expect(card).toContain('data-testid="qr-badge"');
    expect(card).toContain("BrandMarkImage");
    expect(card).toContain("size-11");
    expect(card).toContain("QR code that opens a payment page for @${username}");
  });

  it("shares with navigator.share and falls back to copying", () => {
    expect(card).toContain("navigator.share({ title: `Pay @${username} on Paydeck`, url: link })");
    expect(card).toMatch(/await copy\(\);/);
    expect(card).toContain("Link copied");
    expect(card).toContain("Share");
  });

  it("has a real copy button labelled Copy link", () => {
    expect(card).toContain('type="button"');
    expect(card).toContain('aria-label="Copy link"');
    expect(card).toContain("COPY_MANUAL_MESSAGE");
  });

  it("downloads the QR as paydeck-<username>.png", () => {
    expect(card).toContain("download={`paydeck-${username}.png`}");
  });

  it("dropped the long explanatory paragraph", () => {
    expect(page + card).not.toMatch(/permanent QR|never contain|eligible token/);
  });

  it("has a mobile back arrow to Home and the Receive title", () => {
    expect(page).toContain('href="/app"');
    expect(page).toContain("md:hidden");
    expect(page).toContain(">Receive</h1>");
    expect(pageTitle("/app/receive")).toBe("Receive");
  });
});
