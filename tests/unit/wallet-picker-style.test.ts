import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const picker = read("src/features/wallet/wallet-picker.tsx");
const login = read("src/features/auth/login-wallets.tsx");
const shared = read("src/features/wallet/wallet-buttons.tsx");

describe("wallet picker uses the log in wallet buttons", () => {
  it("shares one button style, logo and label with the log in page", () => {
    expect(shared).toContain("export const WALLET_ROW");
    expect(shared).toContain("detected?.icon ?? WALLET_LOGO[wallet.id]");
    expect(shared).toContain("Continue with {wallet.displayName}");
    expect(shared).toContain("Last used");
    for (const src of [picker, login]) {
      expect(src).toContain('from "@/features/wallet/wallet-buttons"'.replace("@/features/wallet/", src === picker ? "./" : "@/features/wallet/"));
      expect(src).not.toContain("rounded-lg border border-border bg-surface");
    }
  });

  it("lists wallets in the log in order with the same logo source", () => {
    expect(picker).toContain("loginWallets()");
    expect(picker).toContain('from "@/features/auth/login-wallet-list"');
    expect(shared).toContain('import { WALLET_LOGO } from "@/features/auth/login-wallet-list"');
  });

  it("drops the old buttons and long helper text", () => {
    expect(picker).not.toContain("<ul");
    expect(picker).not.toContain("variant=\"secondary\"");
    expect(picker).not.toContain("a.note");
    expect(picker).not.toContain("No wallet was found");
    expect(picker).not.toContain("may stay open");
    expect(picker).not.toContain("log in to Paydeck again");
    expect(picker).not.toContain("a.deeplink.label");
  });

  it("keeps the deeplink, install and open-in-app behavior", () => {
    expect(picker).toContain("pickerActions(w, page, !!deeplink, !!deeplink?.needsSignAndSend)");
    expect(picker).toContain("startDeeplinkFlow({ store, walletId, purpose: deeplink.purpose, returnPath: deeplink.returnPath, context: deeplink.context");
    expect(picker).toContain("undetectedWallets(detected)");
    expect(picker).toContain("Open in ${w.displayName} app");
    expect(picker).toContain("a.link.external ? a.link.label");
  });

  it("is still used by every flow that needs it", () => {
    for (const f of ["src/features/payments/guest-invoice-checkout.tsx", "src/features/payments/checkout.tsx", "src/features/account/replace-wallet.tsx", "src/features/account/recover-wallet.tsx", "src/features/refunds/refund-panel.tsx"]) {
      expect(read(f)).toContain("<WalletPicker");
    }
  });
});
