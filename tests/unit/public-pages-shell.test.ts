import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pageTitle } from "@/features/shell/nav";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");
const invoice = read("src/app/i/[reference]/page.tsx");
const receipt = read("src/app/receipt/[reference]/page.tsx");
const layout = read("src/app/app/layout.tsx");
const shell = read("src/features/shell/account-shell.tsx");

describe("shared account shell", () => {
  it("the /app layout uses the shared AccountShell with requireAccount", () => {
    expect(layout).toContain("<AccountShell account={await requireAccount()}>");
    expect(layout).not.toContain("<AppShell");
  });
  it("the shared helper holds the shell data loading and never redirects", () => {
    expect(shell).toContain("walletKindFor");
    expect(shell).toContain('state.accountType === "merchant"');
    expect(shell).toContain('state.stage === "complete"');
    expect(shell).not.toContain("redirect(");
  });
});

describe("invoice page /i/<reference>", () => {
  it("wraps in the shell only for a completed account, otherwise the standalone PageShell", () => {
    expect(invoice).toContain("completedAccount(user)");
    expect(invoice).toContain("if (!account) return <PageShell>{children}</PageShell>;");
    expect(invoice).toContain("<AccountShell account={account}>");
    expect(invoice).not.toContain("requireAccount");
    expect(invoice).not.toContain("redirect(");
  });
  it("uses the shared PageContainer and a phone only back arrow to /app", () => {
    expect(invoice).toContain("<PageContainer");
    expect(invoice).toContain('href="/app"');
    expect(invoice).toContain("md:hidden");
  });
  it("the invoice card is full width with the form centered at the Pay width", () => {
    expect(invoice).not.toContain('<div className="max-w-xl space-y-4">{children}</div>');
    expect(invoice).toContain("<PageContainer");
    expect(invoice).toContain('<Card>\n        <div className="mx-auto w-full max-w-xl space-y-4">');
    expect(read("src/app/app/pay/page.tsx")).toContain("mx-auto w-full max-w-xl space-y-4");
  });
  it("unavailable invoices use the same frame", () => {
    expect(invoice).toContain("<Unavailable account={account} />");
  });
});

describe("receipt details page /receipt/<reference>", () => {
  it("uses the shell only for a completed account and hides its own title row on desktop", () => {
    expect(receipt).toContain("completedAccount(user)");
    expect(receipt).toContain("account ? <AccountShell account={account}>{page}</AccountShell> : page");
    expect(receipt).toContain('account ? "md:hidden" : ""');
    expect(receipt).not.toContain("requireAccount");
  });
  it("the paper receipt view is not wrapped", () => {
    expect(read("src/app/receipt/[reference]/view/page.tsx")).not.toContain("AccountShell");
  });
});

describe("pageTitle for public pages", () => {
  it("invoice and receipt details have titles", () => {
    expect(pageTitle("/i/INV-abc123")).toBe("Pay invoice");
    expect(pageTitle("/receipt/pay_abc")).toBe("Transaction details");
  });
  it("the paper receipt has none", () => expect(pageTitle("/receipt/pay_abc/view")).toBe(""));
});
