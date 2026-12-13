import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import { connectFirstWallet, findSignerForAddress, WRONG_WALLET_MESSAGE } from "@/features/wallet/find-signer";

const read = (f: string) => readFileSync(path.resolve(__dirname, "../..", f), "utf8");
const src = read("src/features/payments/checkout.tsx");
const guestSrc = read("src/features/payments/guest-invoice-checkout.tsx");

describe("checkout source", () => {
  it("has one Review payment button and no wallet chooser or per wallet buttons", () => {
    expect(src.match(/Review payment/g)?.length).toBe(1);
    expect(guestSrc.match(/Review payment/g)?.length).toBe(1);
    for (const s of [src, guestSrc]) {
      expect(s).not.toContain("walletName");
      expect(s).not.toContain("chosenWallet");
      expect(s).not.toContain("<select");
      expect(s).not.toContain("pay-wallet");
      expect(s).not.toContain("Get quote with");
      expect(s).not.toContain("Sign and pay");
      expect(s).not.toMatch(/wallets\.map/);
    }
  });
  it("review has Back and Send, and Back is a button that does not load a page", () => {
    expect(src).not.toContain("backHref");
    expect(src).toContain("onClick={goBack}");
    expect(src).not.toMatch(/<a [^>]*>\s*Back\s*<\/a>/);
    expect(src).toMatch(/Back\s*<\/Button>/);
    expect(src).toMatch(/Send\s*<\/Button>/);
    expect(guestSrc).toContain("onClick={goBack}");
    expect(guestSrc).not.toMatch(/<a [^>]*>\s*Back\s*<\/a>/);
    expect(guestSrc).toMatch(/Send\s*<\/Button>/);
    expect(read("src/features/payments/pay-form.tsx")).not.toContain("backHref");
    expect(read("src/features/payments/invoice-checkout.tsx")).not.toContain("backHref");
  });
  it("shows the wallet picker only as the no wallet fallback", () => {
    expect(src.match(/<WalletPicker/g)?.length).toBe(2);
    expect(src.match(/needWallet \?/g)?.length).toBe(2);
  });
  it("signed in quote does not need a wallet and the signer must equal the order payer", () => {
    expect(src).toContain("findSignerForAddress(listPayingWallets(), order.payerWallet)");
    expect(src).toContain("connected.current.account.address !== order.payerWallet");
  });
});

function fakeWallet(name: string, opts: { authorized?: string; connectsTo?: string; silentTo?: string }) {
  const account = (address: string) => ({ address }) as unknown as WalletAccount;
  const connect = vi.fn(async (input?: { silent?: boolean }) => {
    const address = input?.silent ? opts.silentTo : opts.connectsTo;
    return { accounts: address ? [account(address)] : [] };
  });
  return { name, accounts: opts.authorized ? [account(opts.authorized)] : [], features: { "standard:connect": { connect } }, connect } as unknown as Wallet & { connect: typeof connect };
}

describe("findSignerForAddress", () => {
  it("returns null when there are no wallets", async () => {
    expect(await findSignerForAddress([], "A")).toBeNull();
  });
  it("uses the wallet already authorized for the address", async () => {
    const other = fakeWallet("o", { authorized: "B", connectsTo: "B" });
    const mine = fakeWallet("m", { authorized: "A", connectsTo: "A" });
    const s = await findSignerForAddress([other, mine], "A");
    expect(s?.wallet).toBe(mine);
    expect(other.connect).not.toHaveBeenCalled();
  });
  it("probes silently before prompting", async () => {
    const other = fakeWallet("o", { connectsTo: "B" });
    const mine = fakeWallet("m", { silentTo: "A", connectsTo: "A" });
    const s = await findSignerForAddress([other, mine], "A");
    expect(s?.wallet).toBe(mine);
    expect(mine.connect).toHaveBeenCalledWith({ silent: true });
  });
  it("never substitutes a different account", async () => {
    const w = fakeWallet("w", { connectsTo: "B" });
    await expect(findSignerForAddress([w], "A")).rejects.toThrow(WRONG_WALLET_MESSAGE);
  });
});

describe("connectFirstWallet", () => {
  it("connects the first wallet and returns its account", async () => {
    const a = fakeWallet("a", { connectsTo: "X" });
    const b = fakeWallet("b", { connectsTo: "Y" });
    const s = await connectFirstWallet([a, b]);
    expect(s?.account.address).toBe("X");
    expect(b.connect).not.toHaveBeenCalled();
    expect(await connectFirstWallet([])).toBeNull();
  });
});
