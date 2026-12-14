import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");

describe("pay a user uses the saved preferred currency", () => {
  it("the Pay page reads the currency from the account on the server", () => {
    const src = read("src/app/app/pay/page.tsx");
    expect(src).toContain("preferredCurrency(user.id)");
    expect(src).toContain("defaultCurrency=");
  });
  it("the checkout has no currency selector and no client currency state", () => {
    const src = read("src/features/payments/checkout.tsx");
    expect(src).not.toMatch(/id="currency"/);
    expect(src).not.toMatch(/setCurrency/);
    expect(src).not.toMatch(/<option>(USD|NGN|EUR)<\/option>/);
    expect(src).toContain("config.defaultCurrency");
  });
  it("the order request body carries no currency from the client", () => {
    expect(read("src/features/payments/checkout.tsx")).not.toMatch(/currency\s*[:,]\s*currency|JSON\.stringify\(\{[^}]*currency/);
  });
  it("the token selector has no currency selector and takes the currency from the server", () => {
    const src = read("src/features/tokens/token-selector.tsx");
    expect(src).not.toContain("<select");
    expect(src).not.toContain("Show values in");
    expect(src).not.toContain("Choose a currency");
    expect(src).not.toMatch(/setCurrency|chooseCurrency|api\/account\/preferences/);
    expect(src).toContain("/app/settings");
    expect(read("src/app/app/tokens/page.tsx")).toContain("preferredCurrency(user.id)");
    expect(read("src/features/payments/checkout.tsx")).toContain("<TokenSelector");
    expect(read("src/features/payments/checkout.tsx")).toContain("currency={currency}");
  });
  it("the settings page keeps its selector", () => {
    expect(read("src/features/account/currency-preference.tsx")).toContain("<SettingSelect");
  });
});
