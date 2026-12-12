import { describe, expect, it } from "vitest";
import { checkConfig, checkPayments, formatReport } from "@/lib/config-check";
import { buildSiwsMessage } from "@/lib/solana/siws";
import { DEVNET_USDC_MINT, MAINNET_USDC_MINT, USDC_TOKEN_PROGRAM, assertNetworkConsistent, deeplinkClusterFor, explorerClusterQuery, networkProblems, parseNetwork, siwsChainIdFor, walletChainFor } from "@/lib/solana/network";

const mainnet = {
  NEXT_PUBLIC_SOLANA_NETWORK: "mainnet-beta",
  SOLANA_USDC_MINT: MAINNET_USDC_MINT,
  SOLANA_USDC_TOKEN_PROGRAM: USDC_TOKEN_PROGRAM,
  SOLANA_RPC_URL: "https://rpc.example/key",
};
const devnet = {
  NEXT_PUBLIC_SOLANA_NETWORK: "devnet",
  SOLANA_USDC_MINT: DEVNET_USDC_MINT,
  SOLANA_USDC_TOKEN_PROGRAM: USDC_TOKEN_PROGRAM,
  SOLANA_RPC_URL: "https://api.devnet.solana.com",
};

describe("network parsing and derived identifiers", () => {
  it("defaults to mainnet-beta and accepts only mainnet-beta or devnet", () => {
    expect(parseNetwork(undefined)).toBe("mainnet-beta");
    expect(parseNetwork("")).toBe("mainnet-beta");
    expect(parseNetwork("mainnet-beta")).toBe("mainnet-beta");
    expect(parseNetwork("devnet")).toBe("devnet");
    expect(parseNetwork("testnet")).toBeNull();
    expect(parseNetwork("mainnet")).toBeNull();
  });

  it("mainnet identifiers are the values the code always used", () => {
    expect(walletChainFor("mainnet-beta")).toBe("solana:mainnet");
    expect(siwsChainIdFor("mainnet-beta")).toBe("mainnet");
    expect(deeplinkClusterFor("mainnet-beta")).toBe("mainnet-beta");
    expect(explorerClusterQuery("mainnet-beta")).toBe("");
  });

  it("devnet identifiers follow the network", () => {
    expect(walletChainFor("devnet")).toBe("solana:devnet");
    expect(siwsChainIdFor("devnet")).toBe("devnet");
    expect(deeplinkClusterFor("devnet")).toBe("devnet");
    expect(explorerClusterQuery("devnet")).toBe("?cluster=devnet");
  });

  it("the SIWS message default to mainnet when the network is unset", () => {
    const fields = { domain: "d.example", uri: "https://d.example", address: "A", purpose: "login" as const, nonce: "n", issuedAt: new Date(0), expiresAt: new Date(1000) };
    expect(buildSiwsMessage(fields)).toContain("Chain ID: mainnet");
    expect(buildSiwsMessage({ ...fields, chainId: "devnet" })).toContain("Chain ID: devnet");
  });
});

describe("cross network validation", () => {
  it("accepts consistent mainnet and devnet configurations", () => {
    expect(networkProblems(mainnet)).toEqual([]);
    expect(networkProblems(devnet)).toEqual([]);
    expect(networkProblems({ ...mainnet, NEXT_PUBLIC_SOLANA_NETWORK: undefined })).toEqual([]);
    expect(() => assertNetworkConsistent(devnet)).not.toThrow();
  });

  it("rejects the devnet mint on mainnet and the mainnet mint on devnet", () => {
    expect(networkProblems({ ...mainnet, SOLANA_USDC_MINT: DEVNET_USDC_MINT }).join()).toContain("canonical Mainnet USDC mint");
    expect(networkProblems({ ...devnet, SOLANA_USDC_MINT: MAINNET_USDC_MINT }).join()).toContain("Devnet USDC mint");
    expect(() => assertNetworkConsistent({ ...devnet, SOLANA_USDC_MINT: MAINNET_USDC_MINT })).toThrow(/Inconsistent/);
  });

  it("an unset network is mainnet, so a devnet mint without the setting is rejected", () => {
    expect(networkProblems({ ...devnet, NEXT_PUBLIC_SOLANA_NETWORK: undefined }).length).toBeGreaterThan(0);
  });

  it("rejects a devnet RPC with mainnet and a mainnet RPC with devnet, including the fallback", () => {
    expect(networkProblems({ ...mainnet, SOLANA_RPC_URL: "https://api.devnet.solana.com" }).join()).toContain("SOLANA_RPC_URL");
    expect(networkProblems({ ...mainnet, SOLANA_RPC_FALLBACK_URL: "https://devnet.helius-rpc.com/?k=1" }).join()).toContain("SOLANA_RPC_FALLBACK_URL");
    expect(networkProblems({ ...devnet, SOLANA_RPC_URL: "https://api.mainnet-beta.solana.com" }).join()).toContain("mainnet endpoint");
    expect(networkProblems({ ...devnet, SOLANA_RPC_FALLBACK_URL: "https://mainnet.helius-rpc.com/?k=1" }).join()).toContain("SOLANA_RPC_FALLBACK_URL");
  });

  it("rejects an unsupported network value and a non classic USDC token program", () => {
    expect(networkProblems({ ...mainnet, NEXT_PUBLIC_SOLANA_NETWORK: "testnet" })).toEqual(["NEXT_PUBLIC_SOLANA_NETWORK must be mainnet-beta or devnet"]);
    expect(networkProblems({ ...devnet, SOLANA_USDC_TOKEN_PROGRAM: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" }).join()).toContain("SOLANA_USDC_TOKEN_PROGRAM");
  });

  it("refuses devnet on a Vercel Production deployment but allows it on Preview", () => {
    expect(networkProblems({ ...devnet, VERCEL_ENV: "production" }).join()).toContain("Production");
    expect(networkProblems({ ...devnet, VERCEL_ENV: "preview" })).toEqual([]);
    expect(networkProblems({ ...mainnet, VERCEL_ENV: "production" })).toEqual([]);
  });

  it("does not judge empty settings (the presence rules report those)", () => {
    expect(networkProblems({ NEXT_PUBLIC_SOLANA_NETWORK: "devnet" })).toEqual([]);
  });
});

describe("config check network reporting", () => {
  const rest = {
    NEXT_PUBLIC_APP_URL: "https://preview.example",
    NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
    SUPABASE_SERVICE_ROLE_KEY: "service",
    COINGECKO_API_KEY: "k",
    COINGECKO_API_BASE_URL: "https://api.coingecko.com/api/v3",
    SIWS_DOMAIN: "preview.example",
    SIWS_URI: "https://preview.example",
    RATE_LIMIT_SECRET: "r".repeat(20),
    RECONCILE_SECRET: "s".repeat(30),
  };

  it("a complete devnet configuration passes and the report names the network", () => {
    const env = { ...rest, ...devnet };
    const results = checkConfig(env);
    expect(results.every((g) => g.ok)).toBe(true);
    expect(formatReport(results, env)).toContain("ACTIVE NETWORK: DEVNET");
  });

  it("a mixed configuration fails the Payments group without echoing values", () => {
    const env = { ...rest, ...devnet, SOLANA_USDC_MINT: MAINNET_USDC_MINT };
    const payments = checkPayments(env);
    expect(payments.ok).toBe(false);
    const report = formatReport(checkConfig(env), env);
    expect(report).not.toContain(MAINNET_USDC_MINT);
    expect(report).toContain("network consistency");
  });

  it("mainnet is reported as Mainnet and an invalid network value is a problem", () => {
    const env = { ...rest, ...mainnet };
    expect(formatReport(checkConfig(env), env)).toContain("ACTIVE NETWORK: mainnet-beta");
    expect(checkConfig({ ...env, NEXT_PUBLIC_SOLANA_NETWORK: "testnet" }).some((g) => !g.ok)).toBe(true);
  });
});

describe("devnet direct USDC listing route", () => {
  it("the portfolio route offers a direct USDC row only on devnet and invents no price", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/app/api/tokens/route.ts", "utf8");
    expect(src).toContain('publicNetwork() === "devnet"');
    // The direct row has no priceUsd field: nothing is fabricated.
    expect(src.slice(src.indexOf("directUsdc:"))).not.toMatch(/priceUsd/);
  });
});
