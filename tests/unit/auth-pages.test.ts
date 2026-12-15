import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LOGIN_WALLET_ORDER, loginWallets, WALLET_LOGO } from "@/features/auth/login-wallet-list";
import { SUPPORTED_WALLETS } from "@/features/wallet/supported-wallets";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const login = read("src/features/auth/login-form.tsx");
const wallets = read("src/features/auth/login-wallets.tsx") + read("src/features/wallet/wallet-buttons.tsx");
const onboarding = read("src/features/onboarding/onboarding.tsx");
const accountStep = onboarding.slice(onboarding.indexOf("function AccountStep"), onboarding.indexOf("function VerifyStep"));
const shell = read("src/components/auth-shell.tsx");

describe("login page", () => {
  it("lists the wallets in order: Phantom, Solflare, Backpack, Jupiter Wallet, Trust Wallet", () => {
    expect(LOGIN_WALLET_ORDER).toEqual(["phantom", "solflare", "backpack", "jupiter", "trust"]);
    expect(loginWallets().map((w) => w.displayName)).toEqual(["Phantom", "Solflare", "Backpack", "Jupiter Wallet", "Trust Wallet"]);
    expect(new Set(LOGIN_WALLET_ORDER)).toEqual(new Set(SUPPORTED_WALLETS.map((w) => w.id)));
    expect(wallets).toContain("Continue with {wallet.displayName}");
  });

  it("has only the allowed text and the required links", () => {
    for (const gone of ["Or sign in with a wallet already linked", "WalletPicker", "Card", "Use a different wallet", "No wallet was found"]) expect(login).not.toContain(gone);
    expect(login).toContain("Log in to Paydeck");
    expect(login).toContain("Email or username");
    expect(login).toContain('href="/reset-password"');
    expect(login).toContain("Forgot password?");
    expect(login).toContain("signupUrlFor(returnTo)");
    expect(login).toContain("Create an account");
    expect(login).toMatch(/<Button type="submit"/);
    expect(login).toContain("<OrDivider />");
  });

  it("keeps the credential and password attributes", () => {
    expect(login).toMatch(/id="identifier"[^>]*autoComplete="username"/);
    expect(login).toMatch(/id="password" label="Password" type="password" autoComplete="current-password"/);
  });

  it("every wallet button has an explicit type, and installed wallets sign in with that wallet", () => {
    expect(wallets).not.toMatch(/<button(?![^>]*type="button")/);
    expect(wallets).toContain("onSignIn(found)");
    expect(wallets).toContain('purpose = "login"');
    expect(wallets).toContain("pickerActions(w, page, true)");
    expect(wallets).toContain("Last used");
  });

  it("does not show the terms line because Paydeck has no terms or privacy pages", () => {
    expect(existsSync(path.join(root, "src/app/terms"))).toBe(false);
    expect(existsSync(path.join(root, "src/app/privacy"))).toBe(false);
    for (const src of [login, wallets, accountStep, shell]) expect(src).not.toMatch(/Terms|Privacy/);
  });
});

describe("sign up page", () => {
  it("has only the fields the flow needs, one submit button and the log in link", () => {
    expect(accountStep).toContain("Create your Paydeck account");
    expect(accountStep).toMatch(/id="email" label="Email" type="email" autoComplete="email"/);
    expect(accountStep).toMatch(/id="password" label="Password \(10\+ characters\)" type="password" autoComplete="new-password"/);
    expect(accountStep).toMatch(/<Button type="submit"/);
    expect(accountStep).toContain("Create account");
    expect(accountStep).toContain("Already have an account?");
    expect(accountStep).toContain("loginUrlFor(returnTo");
  });

  it("has no OR divider, wallet buttons, stepper or explanatory text", () => {
    for (const gone of ["OrDivider", "Wallet", "Stepper", "At least 10 characters.", "hint="]) expect(accountStep).not.toContain(gone);
  });

  it("keeps the password length check", () => {
    expect(accountStep).toContain("password.length < 10");
  });
});

describe("shared auth layout", () => {
  it("uses a visually hidden label for each input, and 48px controls on phones and 44px from 768px", () => {
    expect(shell).toContain('className="sr-only"');
    expect(shell).toContain("htmlFor={id}");
    expect(shell).toContain('"h-12 md:h-11"');
    expect(shell).toContain("max-w-[22rem]");
  });
});

describe("wallet logos", () => {
  it("point at files that exist under public/brand/wallets, and the README names each source", () => {
    const readme = read("public/brand/wallets/README.md");
    for (const file of Object.values(WALLET_LOGO)) {
      expect(file).toMatch(/^\/brand\/wallets\/[a-z]+\.svg$/);
      expect(existsSync(path.join(root, "public", file!))).toBe(true);
      expect(readme).toContain(path.basename(file!));
    }
    expect(Object.keys(WALLET_LOGO)).toEqual(["phantom", "solflare", "backpack", "jupiter"]);
  });

  it("uses same-origin files only and prefers the icon the wallet provides", () => {
    expect(wallets).not.toMatch(/https?:\/\//);
    expect(wallets).toContain("detected?.icon ?? WALLET_LOGO[wallet.id]");
  });
});
