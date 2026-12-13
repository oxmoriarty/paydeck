import { describe, expect, it, vi } from "vitest";
import { HttpSolanaRpc, RpcError } from "@/lib/solana/rpc";
import { fetchMintAccounts } from "@/lib/solana/rpc-mint";

const ok = (result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });

describe("SOLANA_RPC_FALLBACK_URL (RPC reads only)", () => {
  it("uses the fallback only when the primary is unreachable or non-2xx", async () => {
    const f = vi.fn(async (url: string | URL | Request) => {
      if (String(url) === "https://primary.test") throw new Error("down");
      return ok(2039280);
    });
    const rpc = new HttpSolanaRpc("https://primary.test", f as never, "https://fallback.test");
    expect(await rpc.getMinimumBalanceForRentExemption(165)).toBe(2039280n);
    expect(f.mock.calls.map((c) => String(c[0]))).toEqual(["https://primary.test", "https://fallback.test"]);
    const f5 = vi.fn(async (url: string | URL | Request) => (String(url) === "https://primary.test" ? new Response("", { status: 503 }) : ok(1)));
    expect(await new HttpSolanaRpc("https://primary.test", f5 as never, "https://fallback.test").getMinimumBalanceForRentExemption(1)).toBe(1n);
  });
  it("does not ask the fallback when the primary answered (including not found or a JSON-RPC error)", async () => {
    const notFound = vi.fn(async () => ok(null));
    expect(await new HttpSolanaRpc("https://primary.test", notFound as never, "https://fallback.test").getFinalizedTransaction("sig")).toBeNull();
    expect(notFound).toHaveBeenCalledTimes(1);
    const err = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000 } }), { status: 200 }));
    await expect(new HttpSolanaRpc("https://primary.test", err as never, "https://fallback.test").getFinalizedTransaction("sig")).rejects.toMatchObject({ code: "rpc_error" });
    expect(err).toHaveBeenCalledTimes(1);
  });
  it("without a fallback, or when both fail, reports unavailable", async () => {
    const down = vi.fn(async () => {
      throw new Error("down");
    });
    await expect(new HttpSolanaRpc("https://primary.test", down as never).getMinimumBalanceForRentExemption(1)).rejects.toBeInstanceOf(RpcError);
    expect(down).toHaveBeenCalledTimes(1);
    await expect(new HttpSolanaRpc("https://primary.test", down as never, "https://fallback.test").getMinimumBalanceForRentExemption(1)).rejects.toMatchObject({ code: "unavailable" });
  });
  it("mint inspection falls back the same way", async () => {
    const f = vi.fn(async (url: string | URL | Request) => (String(url) === "https://primary.test" ? new Response("", { status: 500 }) : ok({ value: [null] })));
    expect(await fetchMintAccounts("https://primary.test", ["m"], f as never, "https://fallback.test")).toEqual([null]);
    await expect(fetchMintAccounts("https://primary.test", ["m"], f as never)).rejects.toThrow("rpc_unavailable");
  });
});

describe("getAddressLookupTable", () => {
  const ok = (value: unknown) => vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value } })));
  const data = (keys: number) => {
    const b = Buffer.alloc(56 + 32 * keys);
    b.writeUInt32LE(1, 0);
    return b.toString("base64");
  };
  it("returns the addresses of a table owned by the lookup table program, read at confirmed commitment", async () => {
    const f = ok({ owner: "AddressLookupTab1e1111111111111111111111111", data: [data(2), "base64"] });
    const t = await new HttpSolanaRpc("https://primary.test", f as never).getAddressLookupTable("T");
    expect(t).toHaveLength(2);
    expect(String((f.mock.calls[0] as unknown[])[1] && JSON.parse(((f.mock.calls[0] as unknown[])[1] as { body: string }).body).params[1].commitment)).toBe("confirmed");
  });
  it("returns null for a missing account, a foreign owner or malformed table data", async () => {
    expect(await new HttpSolanaRpc("https://primary.test", ok(null) as never).getAddressLookupTable("T")).toBeNull();
    expect(await new HttpSolanaRpc("https://primary.test", ok({ owner: "11111111111111111111111111111111", data: [data(1), "base64"] }) as never).getAddressLookupTable("T")).toBeNull();
    expect(await new HttpSolanaRpc("https://primary.test", ok({ owner: "AddressLookupTab1e1111111111111111111111111", data: ["AAAA", "base64"] }) as never).getAddressLookupTable("T")).toBeNull();
  });
});
