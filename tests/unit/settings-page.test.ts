import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pageTitle } from "@/features/shell/nav";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");
const page = read("src/app/app/settings/page.tsx");
const change = read("src/features/account/change-wallet.tsx");
const recover = read("src/features/account/recover-wallet.tsx");
const accountType = read("src/features/account/account-type-row.tsx");

describe("settings page layout", () => {
  it("has Account, Preferences and Wallet sections in that order", () => {
    const at = ['<SettingsSection title="Account">', '<SettingsSection title="Preferences">', '<SettingsSection title="Wallet">'].map((t) => page.indexOf(t));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });
  it("Account lists Username, Email and Account type; Log out comes last on the page", () => {
    expect(page).toContain('title="Username"');
    expect(page).toContain("user.email &&");
    expect(page).toContain("<AccountTypeRow");
    expect(page.indexOf("<LogoutButton")).toBeGreaterThan(page.indexOf('<SettingsSection title="Wallet">'));
    expect(page.lastIndexOf("</SettingsSection>")).toBeLessThan(page.indexOf("<LogoutButton"));
  });
  it("Preferences hold Currency and Recipient gets (only when available)", () => {
    expect(page).toContain("<CurrencyPreference");
    expect(page).toContain("{recipientGets && <RecipientGetsPreference");
    expect(page).toContain("recipientGetsAvailable");
  });
  it("has none of the settings Paydeck does not have", () => {
    for (const w of ["Manage apps", "Spending approvals", "Quick login", "Auto-lock", "Magic", "Biometrics", "Address book", "Notifications", "Support", "Terms", "Privacy", "Search"]) {
      expect(page, w).not.toContain(w);
    }
  });
  it("phones get a back arrow to Home and a centered Settings title; the desktop top bar title is Settings", () => {
    expect(page).toContain('href="/app"');
    expect(page).toContain("ArrowLeft");
    expect(page).toMatch(/text-center[^>]*>Settings</);
    expect(pageTitle("/app/settings")).toBe("Settings");
  });
  it("the page no longer shows the old long texts or a wallet picker", () => {
    expect(page).not.toContain("WalletPicker");
    expect(page).not.toContain("<ReplaceWallet");
    expect(page).not.toContain("<RecoverWallet");
    expect(page).not.toContain("Connected wallet");
  });
});

describe("account type row", () => {
  it("offers Switch to Merchant only to personal accounts, with the existing form", () => {
    expect(accountType).toContain('const personal = accountType === "personal"');
    expect(accountType).toMatch(/personal \? \(\s*<Button/);
    expect(accountType).toMatch(/personal && open/);
    expect(accountType.match(/<UpgradeForm/g)).toHaveLength(1);
    expect(page.match(/<UpgradeForm/g)).toBeNull();
  });
});

describe("Change wallet", () => {
  it("is one button and the page has no always visible wallet list", () => {
    expect(page.match(/<ChangeWallet/g)).toHaveLength(1);
    expect(change.match(/>\s*Change wallet\s*<\/Button>/g)).toHaveLength(1);
    expect(change).not.toContain("<WalletPicker");
  });
  it("asks one question with two choices that open the existing flows", () => {
    expect(change).toContain("Do you still have your current wallet?");
    expect(change).toContain("Yes, I have it");
    expect(change).toContain("No, I lost it");
    expect(change).toMatch(/onClick=\{\(\) => setStep\("replace"\)\}/);
    expect(change).toMatch(/onClick=\{\(\) => setStep\("recover"\)\}/);
    expect(change).toContain("<ReplaceWallet");
    expect(change).toContain("<RecoverWallet");
  });
  it("is an accessible dialog: role, modal, Escape, focus in and back", () => {
    expect(change).toContain('role="dialog"');
    expect(change).toContain('aria-modal="true"');
    expect(change).toContain('e.key === "Escape"');
    expect(change).toContain(".focus()");
    expect(change).toContain("bg-black/70");
    expect(change).toContain("items-end");
    expect(change).toContain("md:items-center");
  });
  it("reopens the replace step when a first signature is waiting after a wallet app return", () => {
    expect(change).toContain("browserProofStash()?.peek(userId)");
  });
  it("shows a pending recovery as status with Cancel instead of starting a new change", () => {
    expect(change).toContain('view="pending"');
    expect(change).toMatch(/if \(pending\) \{[\s\S]*return <SettingRow[\s\S]*<RecoverWallet recovery=\{recovery\} view="pending"/);
    expect(recover).toContain("Wallet change pending. Completes on");
    expect(recover).toContain("/api/wallet/recovery/cancel");
    expect(recover).toContain("Cancel");
  });
  it("states the admin approval for merchants only", () => {
    expect(recover).toContain("{merchant && \" Merchant accounts also need admin approval.\"}");
    expect(change).toContain("merchant={merchant}");
    expect(page).toContain('merchant={state.accountType === "merchant"}');
  });
  it("keeps the replace and recovery logic, deeplink purposes and return path", () => {
    const replace = read("src/features/account/replace-wallet.tsx");
    for (const t of ["wallet-replace-old", "wallet-replace-new", "/api/wallet/replace"]) expect(replace).toContain(t);
    expect(replace).toContain('returnPath: "/app/settings"');
    for (const t of ["/api/wallet/recovery/email-code", "/api/wallet/recovery/email-verify", "/api/wallet/recovery/request", "wallet-recovery"]) expect(recover).toContain(t);
    expect(recover).toContain('returnPath: "/app/settings"');
  });
  it("embedded only panels stay gated", () => {
    expect(page).toContain('walletKind === "embedded" && <EmbeddedWalletPanel');
    expect(change).toContain('embedded && step === "ask" ? "replace"');
  });
});

describe("settings controls", () => {
  it("currency and recipient gets are selects that save on change with a short Saved", () => {
    for (const f of ["currency-preference", "recipient-gets-preference"]) {
      const s = read(`src/features/account/${f}.tsx`);
      expect(s).toContain("<SettingSelect");
      expect(s).toContain("/api/account/preferences");
      expect(s).toContain(">Saved<");
    }
  });
  it("the descriptions are short and the old long texts are gone", () => {
    expect(read("src/features/account/currency-preference.tsx")).toContain("Used for amounts across Paydeck.");
    expect(read("src/features/account/recipient-gets-preference.tsx")).toContain("What people get when you pay with a token other than USDC.");
    expect(change).toContain("Switch the wallet linked to your account.");
    expect(recover).not.toContain("Pending payments keep their original recipient");
  });
  it("the Log out button is present", () => {
    expect(page).toContain("<LogoutButton");
  });
});
