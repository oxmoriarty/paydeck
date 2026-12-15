import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ONBOARDING_STEPS } from "@/components/onboarding-stepper";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const onboarding = read("src/features/onboarding/onboarding.tsx");
const stepper = read("src/components/onboarding-stepper.tsx");
const wallets = read("src/features/auth/login-wallets.tsx");
const section = (from: string, to?: string) => onboarding.slice(onboarding.indexOf(from), to ? onboarding.indexOf(to) : undefined);
const verify = section("function VerifyStep", "function UsernameStep");
const username = section("function UsernameStep", "const ACCOUNT_OPTIONS");
const type = section("function TypeStep", "export function WalletStep");
const wallet = section("export function WalletStep");

describe("onboarding stepper", () => {
  it("has the four step names in order", () => {
    expect(ONBOARDING_STEPS).toEqual(["Verify Email", "Choose a Username", "Account type", "Connect wallet"]);
  });

  it("is an ordered list with aria-current on the current step and hidden state text", () => {
    expect(stepper).toContain("<ol");
    expect(stepper).toContain('aria-current={state === "current" ? "step" : undefined}');
    expect(stepper).toContain("sr-only");
    expect(stepper).toContain("Completed");
    expect(stepper).toContain("<Check");
  });

  it("is absent on the sign up step and shown above the card on steps 1 to 4", () => {
    const accountBranch = onboarding.slice(onboarding.indexOf("if (step === 0)"), onboarding.indexOf("</AuthShell>"));
    expect(accountBranch).not.toContain("OnboardingStepper");
    expect(onboarding).toContain("<CardShell header={<OnboardingStepper current={step - 1} />}");
    for (const n of [1, 2, 3, 4]) expect(onboarding).toContain(`step === ${n} &&`);
  });
});

describe("onboarding steps", () => {
  it("verify step: short copy, Resend mail, Cancel, no code input, no extra text", () => {
    expect(verify).toContain("Check your email");
    expect(verify).toContain("We sent a link to");
    expect(verify).toContain("Resend mail");
    expect(verify).toContain('label="Cancel"');
    expect(verify).not.toContain("OTP");
    for (const gone of ["You cannot connect a wallet", "Open it to confirm", "Log in instead", "I have verified my email", "Verify your email"]) expect(onboarding).not.toContain(gone);
  });

  it("username step: card style, availability check kept, no explanation", () => {
    expect(username).toContain("Choose a username");
    expect(username).toContain("/api/onboarding/username-available");
    expect(username).toContain('type="submit"');
    expect(onboarding).not.toContain("People pay you by username");
    expect(onboarding).toContain('idle: ""');
  });

  it("account type step: accessible radio group with a short subtitle and a chevron", () => {
    expect(type).toContain('role="radiogroup"');
    expect(type).toContain('role="radio"');
    expect(type).toContain("aria-checked={checked}");
    expect(type).toContain("ArrowDown");
    expect(type).toContain("ArrowUp");
    expect(type).toContain("ChevronRight");
    expect(type).toContain("You can upgrade later.");
    expect(onboarding).toContain("Send and receive payments.");
    expect(onboarding).toContain("Get paid with invoices.");
    expect(onboarding).not.toContain("Create invoices and accept payments from customers");
  });

  it("wallet step reuses the login wallet buttons with purpose link and the same flow", () => {
    expect(wallet).toContain('<LoginWallets detected={wallets} busy={busy !== null} returnTo="/app" purpose="link"');
    expect(wallet).toContain("Connect your wallet");
    expect(wallet).toContain('purpose: "signup"');
    expect(wallet).not.toContain("Create a wallet");
    expect(wallet).not.toContain("Connect my wallet");
    expect(wallet).not.toContain("<OrDivider />");
    expect(wallet).not.toContain("WalletPicker");
    expect(wallet).not.toContain("Paydeck never holds your funds");
    expect(wallets).toContain('purpose = "login"');
    expect(wallets).toContain("startDeeplinkFlow({ store, walletId, purpose, returnPath");
    expect(read("src/features/auth/login-form.tsx")).toContain("<LoginWallets");
  });
});
