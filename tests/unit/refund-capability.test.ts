import { describe, expect, it } from "vitest";
import { deeplinkRefundCapability } from "@/features/wallet/deeplink/payment-flows";
import { assertRefundCapable, assertRefundSigner, detectRefundCapability, mapWalletError, RefundWalletError, unsupportedRefundMessage } from "@/lib/wallet/refund-capability";
import { buildUsdcTransfer } from "@/lib/solana/transfer";
import { parseTransaction, signedBy } from "@/lib/solana/transaction";
import { BLOCKHASH, PAYER, RECIPIENT, TOKEN_PROGRAM, USDC } from "../fixtures/solana";

const w = (...f: string[]) => ({ features: Object.fromEntries(f.map((k) => [k, {}])) });

describe("detectRefundCapability", () => {
  it("supports wallets with connect and signAndSendTransaction", () => {
    expect(detectRefundCapability(w("standard:connect", "solana:signAndSendTransaction", "solana:signTransaction"))).toEqual({ status: "supported", method: "solana:signAndSendTransaction" });
  });
  it("reports sign only wallets as sign_only and never as supported (no relay, no client broadcast)", () => {
    const cap = detectRefundCapability(w("standard:connect", "solana:signTransaction", "solana:signMessage"));
    expect(cap).toEqual({ status: "sign_only", method: null });
  });
  it("reports wallets without connect and without any transaction method", () => {
    expect(detectRefundCapability(w("solana:signAndSendTransaction")).status).toBe("no_connect");
    expect(detectRefundCapability(w("standard:connect", "solana:signMessage")).status).toBe("unsupported");
  });
});

describe("assertRefundCapable", () => {
  it("returns the method for a capable wallet", () => {
    expect(assertRefundCapable("Phantom", w("standard:connect", "solana:signAndSendTransaction"))).toBe("solana:signAndSendTransaction");
  });
  it("throws actionable errors per unsupported status and names the wallet", () => {
    const cases: [string[], string][] = [
      [["standard:connect", "solana:signTransaction"], "wallet_sign_only"],
      [["solana:signAndSendTransaction"], "wallet_no_connect"],
      [["standard:connect"], "wallet_unsupported"],
    ];
    for (const [features, code] of cases) {
      try {
        assertRefundCapable("Acme", w(...features));
        throw new Error("should have thrown");
      } catch (e) {
        expect(e).toBeInstanceOf(RefundWalletError);
        expect((e as RefundWalletError).code).toBe(code);
        expect((e as Error).message).toContain("Acme");
        expect((e as Error).message).toContain("Nothing was sent");
      }
    }
  });
  it("sign only message says Paydeck will not send for the merchant", () => {
    expect(unsupportedRefundMessage("X", "sign_only")).toContain("will not send a refund on your behalf");
  });
});

describe("transaction authorization", () => {
  it("rejects a connected account that is not the bound merchant wallet and accepts the right one", () => {
    expect(() => assertRefundSigner(PAYER, RECIPIENT)).toThrowError(/Nothing was sent/);
    try {
      assertRefundSigner(PAYER, RECIPIENT);
    } catch (e) {
      expect((e as RefundWalletError).code).toBe("wrong_signer");
    }
    expect(() => assertRefundSigner(RECIPIENT, RECIPIENT)).not.toThrow();
  });
  it("the built refund transaction needs only the merchant signature and is unsigned (no server custody)", async () => {
    const r = await buildUsdcTransfer({ sender: RECIPIENT, recipient: PAYER, usdcMint: USDC, usdcTokenProgram: TOKEN_PROGRAM, amountBaseUnits: 1_000_000n, decimals: 6, recentBlockhash: BLOCKHASH, createRecipientAta: false });
    const tx = parseTransaction(r.transactionBase64);
    expect(tx.numRequiredSignatures).toBe(1);
    expect(tx.accountKeys[0]).toBe(RECIPIENT);
    expect(signedBy(tx, RECIPIENT)).toBe(false);
  });
  it("maps wallet rejections and failures without leaking raw errors", () => {
    expect(mapWalletError(new Error("User rejected the request")).code).toBe("wallet_rejected");
    const failed = mapWalletError(new Error("RPC https://secret.example/key failed"));
    expect(failed.code).toBe("wallet_failed");
    expect(failed.message).not.toContain("secret");
  });
});

describe("deeplinkRefundCapability", () => {
  it("supports Solflare and Backpack only", () => {
    expect(deeplinkRefundCapability("solflare")).toEqual({ status: "supported" });
    expect(deeplinkRefundCapability("backpack")).toEqual({ status: "supported" });
  });
  it("keeps Phantom, Jupiter, Trust and unknown wallets unsupported with an actionable message", () => {
    for (const id of ["phantom", "jupiter", "trust", "nope"]) expect(deeplinkRefundCapability(id).status).toBe("unsupported");
    const phantom = deeplinkRefundCapability("phantom");
    expect(phantom.status === "unsupported" && phantom.message).toContain("Nothing was sent");
  });
});
