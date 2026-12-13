import { TOKEN_IMAGE_HOSTS } from "../market/token-image";
import { privyHostsForCsp } from "../embedded/config";

/**
 * Content Security Policy with a per request nonce for scripts (no `unsafe-inline` for script-src).
 * `strict-dynamic` lets nonced Next.js scripts load their chunks. Styles keep `unsafe-inline` because
 * React inline style attributes and Next.js injected styles need it; styles cannot execute code.
 * Wallet extensions inject into the page, not through connect-src, so connect-src stays limited to
 * the app origin and Supabase. Provider keys never reach the browser.
 * Privy hosts (embedded wallets) are added only when `privySolanaRpcUrl` is given, which happens only when embedded
 * wallets are enabled by their environment variables.
 */
export function buildCsp(opts: { nonce: string; supabaseUrl?: string; isDev: boolean; privySolanaRpcUrl?: string }): string {
  const supabase = opts.supabaseUrl?.trim() ?? "";
  const wss = supabase.startsWith("https://") ? supabase.replace("https://", "wss://") : "";
  const privy = opts.privySolanaRpcUrl ? privyHostsForCsp(opts.privySolanaRpcUrl) : null;
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${opts.nonce}' 'strict-dynamic'${opts.isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${TOKEN_IMAGE_HOSTS.map((h) => `https://${h}`).join(" ")}`,
    "font-src 'self' data:",
    // Camera streams are MediaStream objects, not URLs. blob: is kept for browsers that wrap them.
    "media-src 'self' blob:",
    `connect-src ${["'self'", supabase, wss, ...(privy?.connect ?? []), opts.isDev ? "ws:" : ""].filter(Boolean).join(" ")}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ];
  if (privy) {
    directives.push(`frame-src ${privy.frame.join(" ")}`, `child-src ${privy.frame.slice(0, 3).join(" ")}`);
  }
  if (!opts.isDev) directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}

export function newNonce(): string {
  return btoa(crypto.randomUUID());
}
