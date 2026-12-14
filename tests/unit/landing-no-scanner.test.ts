import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");

describe("scanner placement", () => {
  it("the landing page has no scanner or camera code", () => {
    const src = read("src/app/page.tsx");
    expect(src).not.toMatch(/QrScanner|qr-scanner|getUserMedia|mediaDevices|<video/);
  });
  it("the in-app pages keep the scanner", () => {
    expect(read("src/features/home/home-top.tsx")).toContain("QrScanner");
    expect(read("src/app/app/pay/page.tsx")).toContain("QrScanner");
  });
});
