import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PAGE_CONTAINER_CLASS } from "@/components/page-container";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");

const APP_PAGES = [
  "src/app/app/page.tsx",
  "src/app/app/activity/page.tsx",
  "src/app/app/deposit/page.tsx",
  "src/app/app/invoices/page.tsx",
  "src/app/app/invoices/[reference]/page.tsx",
  "src/app/app/pay/page.tsx",
  "src/app/app/receive/page.tsx",
  "src/app/app/sales/page.tsx",
  "src/app/app/settings/page.tsx",
  "src/app/app/tokens/page.tsx",
];

describe("shared page width", () => {
  it("the container is one max-w-6xl class with the Home padding", () => {
    expect(PAGE_CONTAINER_CLASS).toBe("mx-auto w-full max-w-6xl px-4 py-4 md:px-8 md:pb-8");
  });
  it.each([...APP_PAGES, "src/app/receipt/[reference]/page.tsx"])("%s uses PageContainer and no own width", (file) => {
    const src = read(file);
    expect(src).toContain("<PageContainer");
    expect(src).not.toContain("PageShell");
    expect(src).not.toContain("<main");
    expect(src).not.toMatch(/max-w-(3xl|xl|\[480px\])[^"]*px-4/);
  });
  it("every page under src/app/app is covered", () => {
    const found = (execSync("find src/app/app -name page.tsx", { cwd: path.resolve(__dirname, "../..") }) as Buffer)
      .toString()
      .split("\n")
      .filter(Boolean)
      .sort();
    expect(found).toEqual([...APP_PAGES].sort());
  });
  it("the narrow parts keep their widths", () => {
    expect(read("src/features/account/receive-card.tsx")).toContain("max-w-[420px]");
    expect(read("src/app/app/pay/page.tsx")).toContain("mx-auto w-full max-w-xl");
    expect(read("src/app/receipt/[reference]/view/page.tsx")).toContain("max-w-[480px]");
  });
  it("PageShell is unchanged for other pages", () => {
    expect(read("src/components/ui.tsx")).toContain("mx-auto flex min-h-screen w-full max-w-xl flex-col justify-center gap-6 px-4 py-10");
  });
});
