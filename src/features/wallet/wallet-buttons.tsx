import { Wallet } from "lucide-react";
import { AUTH_CONTROL } from "@/components/auth-shell";
import { WALLET_LOGO } from "@/features/auth/login-wallet-list";
import type { SupportedWallet } from "./supported-wallets";
import type { SolanaWallet } from "./wallet-standard";

/** One wallet button style for the log in page and the wallet picker: 48px on phones, 44px from 768px. */
export const WALLET_ROW = `press ${AUTH_CONTROL} relative flex w-full items-center gap-2 rounded-lg border border-border bg-surface px-3 text-sm font-semibold text-fg transition-colors hover:bg-[#222226] disabled:cursor-not-allowed disabled:opacity-50`;

export function WalletLogo({ wallet, detected }: { wallet: SupportedWallet; detected?: SolanaWallet }) {
  // The wallet's own icon (a data URI it provides through Wallet Standard) wins over the file in public/brand/wallets.
  const src = detected?.icon ?? WALLET_LOGO[wallet.id];
  /* eslint-disable-next-line @next/next/no-img-element */
  return src ? <img src={src} alt="" className="size-5 shrink-0 rounded-[4px] object-contain" /> : <Wallet className="size-5 shrink-0 text-muted" aria-hidden />;
}

/** Logo, centered label ("Continue with <Wallet>" unless `text` is given) and the "Last used" badge slot. */
export function WalletButtonLabel({ wallet, detected, lastUsed, text }: { wallet: SupportedWallet; detected?: SolanaWallet; lastUsed: boolean; text?: string }) {
  return (
    <>
      <WalletLogo wallet={wallet} detected={detected} />
      <span className="flex-1 truncate text-center">{text ?? <>Continue with {wallet.displayName}</>}</span>
      {lastUsed ? <span className="shrink-0 rounded-full bg-border px-2 py-0.5 text-[11px] font-medium text-muted">Last used</span> : <span className="size-5 shrink-0" aria-hidden />}
    </>
  );
}
