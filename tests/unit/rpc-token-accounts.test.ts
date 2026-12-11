import { describe, expect, it, vi } from "vitest";
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "@/lib/solana/mint-policy";
import { fetchWalletTokenAccounts } from "@/lib/solana/rpc-token-accounts";
import { OWNER, USDC } from "../fixtures/portfolio";

const entry = (pubkey: string, mint: string, amount: string, state = "initialized", decimals = 6) => ({
  pubkey,
  account: { data: { parsed: { info: { mint, state, tokenAmount: { amount, decimals } } } } },
});
const ok = (value: unknown[]) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value } }), { status: 200 });

describe("fetchWalletTokenAccounts", () => {
  it("queries both token programs and merges the accounts", async () => {
    const f = vi.fn(async (_u: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.method).toBe("getTokenAccountsByOwner");
      expect(body.params[0]).toBe(OWNER);
      return body.params[1].programId === TOKEN_PROGRAM ? ok([entry("a1", USDC, "1550000")]) : ok([entry("a2", USDC, "7", "frozen")]);
    });
    const out = await fetchWalletTokenAccounts("https://rpc.test", OWNER, f as never);
    expect(out).toEqual([
      { address: "a1", mint: USDC, program: "token", amount: 1_550_000n, decimals: 6, state: "initialized" },
      { address: "a2", mint: USDC, program: "token-2022", amount: 7n, decimals: 6, state: "frozen" },
    ]);
    const programs = f.mock.calls.map((c) => JSON.parse(String(c[1]?.body)).params[1].programId);
    expect(programs.sort()).toEqual([TOKEN_PROGRAM, TOKEN_2022_PROGRAM].sort());
  });

  it("fails the whole read on a malformed entry instead of dropping a balance", async () => {
    const f = vi.fn(async () => ok([{ pubkey: "x", account: { data: { parsed: { info: {} } } } }]));
    await expect(fetchWalletTokenAccounts("https://rpc.test", OWNER, f as never)).rejects.toThrow("rpc_malformed");
  });

  it("uses the fallback only when the primary is unreachable", async () => {
    const f = vi.fn(async (url: unknown) => {
      if (String(url).includes("primary")) throw new Error("down");
      return ok([]);
    });
    await expect(fetchWalletTokenAccounts("https://primary.test", OWNER, f as never, "https://fallback.test")).resolves.toEqual([]);
    await expect(fetchWalletTokenAccounts("https://primary.test", OWNER, f as never)).rejects.toThrow("rpc_unavailable");
  });
});
