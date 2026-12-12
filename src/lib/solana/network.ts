/**
 * Solana network selection and the cross-network consistency rules.
 *
 * Dependency free on purpose: scripts/check-config.mjs loads it directly with Node, and client code reads
 * the public network setting through it. The default is mainnet-beta. `devnet` exists only so a separate,
 * non production preview can test direct USDC transfers with free test tokens. It is never a fallback:
 * an unset or empty value is mainnet-beta, and any other value is rejected.
 */

export type SolanaNetwork = "mainnet-beta" | "devnet";

export const MAINNET_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
/** Circle's published Solana Devnet USDC mint (developers.circle.com/stablecoins/usdc-contract-addresses). */
export const DEVNET_USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
/** Classic SPL Token program. Both the Mainnet and the Devnet USDC mints are owned by it. */
export const USDC_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/** Wallet Standard chain identifiers (Solana Wallet Standard). */
export type WalletChain = "solana:mainnet" | "solana:devnet";

export function parseNetwork(raw: string | undefined | null): SolanaNetwork | null {
  const v = (raw ?? "").trim();
  if (v === "") return "mainnet-beta";
  return v === "mainnet-beta" || v === "devnet" ? v : null;
}

/** The configured network, or mainnet-beta when unset. Throws on an unsupported value so it can never be guessed. */
export function networkOrThrow(raw: string | undefined | null): SolanaNetwork {
  const n = parseNetwork(raw);
  if (!n) throw new Error("NEXT_PUBLIC_SOLANA_NETWORK must be mainnet-beta or devnet");
  return n;
}

export const walletChainFor = (n: SolanaNetwork): WalletChain => (n === "devnet" ? "solana:devnet" : "solana:mainnet");
/** SIWS "Chain ID" line. Mainnet keeps the value the message has always carried. */
export const siwsChainIdFor = (n: SolanaNetwork): string => (n === "devnet" ? "devnet" : "mainnet");
export const deeplinkClusterFor = (n: SolanaNetwork): "mainnet-beta" | "devnet" => n;
export const explorerClusterQuery = (n: SolanaNetwork): string => (n === "devnet" ? "?cluster=devnet" : "");

/**
 * The public setting, read with a literal property access so Next inlines it into client bundles.
 * Unset means mainnet-beta. A client never gets an invalid value here: server validation rejects it first,
 * and an invalid value falls back to mainnet-beta, the safe default, rather than to devnet.
 */
export function publicNetwork(): SolanaNetwork {
  return parseNetwork(process.env.NEXT_PUBLIC_SOLANA_NETWORK) ?? "mainnet-beta";
}

type Env = Record<string, string | undefined>;

function hostOf(raw: string): string | null {
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Hostnames that clearly name a Solana cluster. A host that names none is not judged (custom and private RPC hosts). */
function rpcCluster(host: string): "mainnet" | "devnet" | "testnet" | null {
  if (/(^|[.-])devnet([.-]|$)/.test(host)) return "devnet";
  if (/(^|[.-])testnet([.-]|$)/.test(host)) return "testnet";
  if (/(^|[.-])mainnet([.-]|$)/.test(host)) return "mainnet";
  return null;
}

/**
 * Every way the network settings can disagree. Empty means consistent. Messages name variables and rules only,
 * never values. An empty mint or RPC is not judged here (the presence rules report it).
 *
 * mainnet-beta: the USDC mint must be the canonical Mainnet mint and the RPC must not name devnet or testnet.
 * devnet: the USDC mint must be Circle's Devnet mint, the RPC must not name mainnet, and a Vercel Production
 * deployment (VERCEL_ENV=production) is refused.
 */
export function networkProblems(env: Env): string[] {
  const problems: string[] = [];
  const raw = (env.NEXT_PUBLIC_SOLANA_NETWORK ?? "").trim();
  const network = parseNetwork(raw);
  if (!network) return ["NEXT_PUBLIC_SOLANA_NETWORK must be mainnet-beta or devnet"];

  const mint = (env.SOLANA_USDC_MINT ?? "").trim();
  const program = (env.SOLANA_USDC_TOKEN_PROGRAM ?? "").trim();
  const expectedMint = network === "devnet" ? DEVNET_USDC_MINT : MAINNET_USDC_MINT;
  if (mint && mint !== expectedMint) {
    problems.push(
      network === "devnet"
        ? "SOLANA_USDC_MINT must be the Devnet USDC mint when NEXT_PUBLIC_SOLANA_NETWORK=devnet (a Mainnet mint on a Devnet deployment is refused)"
        : "SOLANA_USDC_MINT must be the canonical Mainnet USDC mint when the network is mainnet-beta (the Devnet mint on a Mainnet deployment is refused)",
    );
  }
  if (program && program !== USDC_TOKEN_PROGRAM) problems.push("SOLANA_USDC_TOKEN_PROGRAM must be the classic SPL Token program for USDC");

  for (const name of ["SOLANA_RPC_URL", "SOLANA_RPC_FALLBACK_URL"] as const) {
    const url = (env[name] ?? "").trim();
    const host = url ? hostOf(url) : null;
    if (!host) continue;
    const cluster = rpcCluster(host);
    if (network === "mainnet-beta" && (cluster === "devnet" || cluster === "testnet")) problems.push(`${name} names a ${cluster} endpoint but the network is mainnet-beta`);
    if (network === "devnet" && cluster === "mainnet") problems.push(`${name} names a mainnet endpoint but the network is devnet`);
  }

  // Vercel sets VERCEL_ENV to production only for the Production deployment. Devnet is never allowed there.
  if (network === "devnet" && (env.VERCEL_ENV ?? "").trim() === "production") {
    problems.push("NEXT_PUBLIC_SOLANA_NETWORK=devnet is refused on a Vercel Production deployment. Run devnet only on a Preview deployment");
  }
  return problems;
}

/** Fails closed at runtime. Used where payment settings are first read, so a mixed configuration never serves payments. */
export function assertNetworkConsistent(env: Env): void {
  const problems = networkProblems(env);
  if (problems.length > 0) throw new Error(`Inconsistent Solana network configuration: ${problems.join("; ")}`);
}
