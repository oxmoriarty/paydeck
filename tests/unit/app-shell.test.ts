import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { initials, isActive, isTabActive, shortAddress, sidebarItems, TAB_ITEMS } from "@/features/shell/nav";
import { portfolioTotal } from "@/features/home/total";
import { usdcTwoDecimals } from "@/lib/format/usdc";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");
const labels = (o: { merchant: boolean; deposit: boolean }) => sidebarItems(o).map((i) => i.label);

describe("sidebar items", () => {
  it("personal accounts: Home, Pay, Receive, Activity, Settings in order", () => {
    expect(labels({ merchant: false, deposit: false })).toEqual(["Home", "Pay", "Receive", "Activity", "Settings"]);
  });
  it("merchants also get Invoices and Sales before Settings", () => {
    expect(labels({ merchant: true, deposit: false })).toEqual(["Home", "Pay", "Receive", "Activity", "Invoices", "Sales", "Settings"]);
  });
  it("Deposit appears only when asked for", () => {
    expect(labels({ merchant: false, deposit: true })).toContain("Deposit");
    expect(labels({ merchant: true, deposit: false })).not.toContain("Deposit");
  });
  it("links point at the existing routes", () => {
    expect(sidebarItems({ merchant: true, deposit: true }).map((i) => i.href)).toEqual([
      "/app", "/app/pay", "/app/receive", "/app/activity", "/app/invoices", "/app/sales", "/app/deposit", "/app/settings",
    ]);
  });
});

describe("bottom tab bar", () => {
  it("has exactly four tabs: Home, Pay, Activity, Settings", () => {
    expect(TAB_ITEMS.map((i) => i.label)).toEqual(["Home", "Pay", "Activity", "Settings"]);
  });
  it("keeps Home highlighted on pages reached from Home", () => {
    expect(isTabActive("/app/sales", "/app")).toBe(true);
    expect(isTabActive("/app/invoices/abc", "/app")).toBe(true);
    expect(isTabActive("/app/pay", "/app")).toBe(false);
  });
});

describe("active route", () => {
  it("Home matches only /app", () => {
    expect(isActive("/app", "/app")).toBe(true);
    expect(isActive("/app/pay", "/app")).toBe(false);
  });
  it("other items match their sub pages but not look-alikes", () => {
    expect(isActive("/app/invoices/INV1", "/app/invoices")).toBe(true);
    expect(isActive("/app/invoicesx", "/app/invoices")).toBe(false);
  });
  it("helpers", () => {
    expect(initials("ada_o")).toBe("AD");
    expect(shortAddress("ABCDEFGHIJKLMNOP")).toBe("ABCD...MNOP");
  });
});

describe("shell source", () => {
  const shell = read("src/features/shell/app-shell.tsx");
  it("marks the active link with aria-current and keeps 44px targets", () => {
    expect(shell.match(/aria-current=\{active \? "page" : undefined\}/g)).toHaveLength(2);
    expect(shell).toContain("min-h-11");
    expect(shell).toContain("env(safe-area-inset-bottom)");
  });
  it("remembers the collapse choice in localStorage and offers a toggle", () => {
    expect(shell).toContain("useLocalFlag(SIDEBAR_COLLAPSED_KEY)");
    expect(read("src/features/shell/use-local-flag.ts")).toContain("localStorage");
    expect(shell).toMatch(/Collapse sidebar/);
  });
  it("uses the logo component and puts logout in the sidebar", () => {
    expect(shell).toContain("<BrandLogo");
    expect(shell).toContain("<LogoutButton");
    expect(read("src/components/auth-shell.tsx")).toContain("<BrandLogo");
  });
  it("wraps every /app page through the layout", () => {
    expect(read("src/app/app/layout.tsx")).toContain("<AccountShell");
    expect(read("src/features/shell/account-shell.tsx")).toContain("<AppShell");
  });
  it("has no search, bell, swap, stake or other features Paydeck lacks", () => {
    const all = [shell, read("src/features/home/home-top.tsx"), read("src/app/app/page.tsx"), read("src/features/shell/nav.ts")]
      .join("\n")
      .replace(/^import .*$/gm, "");
    expect(all).not.toMatch(/\b(swap|stake|staking|earn|perps|stocks|nfts?|market|explore|trade|bell|notification|search|promo)\b/i);
  });
});

describe("account home source", () => {
  const home = read("src/app/app/page.tsx");
  const top = read("src/features/home/home-top.tsx");
  it("hides the balance with a remembered toggle", () => {
    expect(top).toContain('useLocalFlag(BALANCE_HIDDEN_KEY)');
    expect(top).toContain('"Hide balance"');
    expect(top).toContain('"Show balance"');
  });
  it("loads the portfolio on the client and never blocks the page on it", () => {
    expect(top).toContain("usePortfolio(");
    expect(home).not.toMatch(/portfolioService|api\/tokens/);
  });
  it("shows a dash and a retry when the balance fails", () => {
    expect(top).toContain("Couldn&apos;t load balance");
    expect(top).toContain("portfolio.retry");
  });
  it("always has four actions with Scan opening the scanner sheet", () => {
    expect(top).toContain("sheet");
    for (const l of ["Pay", "Receive", "Scan", "Deposit", "Invoice", "Activity"]) expect(top).toContain(`label: "${l}"`);
  });
  it("has empty states for tokens and activity", () => {
    expect(top).toContain("No tokens yet.");
    expect(home).toContain("No payments yet.");
  });
  it("has no Accept invoices card, no upgrade form and no old details list on Home", () => {
    expect(home).not.toContain("Accept invoices");
    expect(home).not.toContain("UpgradeForm");
    expect(home).not.toMatch(/<dl|Account type|Verified wallet|Preferred currency|LogoutButton/);
  });
  it("is a single full width column with Recent activity after the Tokens card (HomeTop)", () => {
    expect(home).not.toMatch(/lg:grid-cols|22rem|lg:col-span/);
    expect(home).toContain("<PageContainer");
    expect(home.indexOf("<HomeTop")).toBeGreaterThan(-1);
    expect(home.indexOf('aria-label="Recent activity"')).toBeGreaterThan(home.indexOf("<HomeTop"));
    expect(home.indexOf('aria-label="Recent activity"')).toBeGreaterThan(home.indexOf('aria-label="Merchant"'));
    expect(home).toContain("RECENT = 4");
    expect(home.trimEnd().endsWith("</section>\n    </PageContainer>\n  );\n}")).toBe(true);
  });
  it("renders the merchant cards between the balance card and the Tokens card", () => {
    expect(home.indexOf('aria-label="Merchant"')).toBeGreaterThan(home.indexOf("<HomeTop"));
    expect(home.indexOf('aria-label="Merchant"')).toBeLessThan(home.indexOf("</HomeTop>"));
    expect(home).not.toContain("</HomeTop>\n      {merchant");
    expect(top).toContain("{children}");
    expect(top.indexOf("{children}")).toBeGreaterThan(top.indexOf("ScanTrigger"));
    expect(top.indexOf("{children}")).toBeLessThan(top.indexOf('aria-label="Tokens"'));
  });
  it("shows Received with two decimals and no estimate", () => {
    expect(home).toContain("usdcTwoDecimals(received)");
    expect(home).not.toMatch(/estimate|about \$\{/);
    expect(usdcTwoDecimals("2275200")).toBe("2.28 USDC");
  });
  it("lists the top five tokens", () => {
    expect(top).toContain("TOP_TOKENS = 5");
  });
});

describe("settings", () => {
  it("keeps the upgrade form's confirmation and request", () => {
    const f = read("src/features/account/upgrade-form.tsx");
    expect(f).toContain("Switch to Merchant? This can&apos;t be undone.");
    for (const l of ["Confirm", "Cancel", "Switch to Merchant", "Business name"]) expect(f).toContain(l);
    expect(f).toContain("/api/account/upgrade");
    // The request is sent only from the Confirm button, never from the form submit.
    expect(f).toMatch(/onClick=\{upgrade\}/);
    expect(f).not.toMatch(/onSubmit=\{async/);
  });
});

describe("portfolioTotal", () => {
  it("sums exactly and groups thousands", () => {
    expect(portfolioTotal([{ fiatValue: "1000.10" }, { fiatValue: "0.20" }], "USD")).toBe("$1,000.30");
    expect(portfolioTotal([{ fiatValue: "1500" }], "NGN")).toBe("\u20a61,500.00");
  });
  it("is zero for no tokens and null when a value is missing", () => {
    expect(portfolioTotal([], "USD")).toBe("$0.00");
    expect(portfolioTotal([{ fiatValue: "1" }, {}], "USD")).toBeNull();
  });
});
