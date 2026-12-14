"use client";

import { useState } from "react";
import { Check, Copy, Wallet } from "lucide-react";
import { SettingRow } from "./setting-row";
import { copyText } from "./copy-text";

/** The linked wallet: its name when known (a Paydeck wallet), a short address, and a copy button. */
export function LinkedWalletRow({ address, walletKind }: { address: string; walletKind: "external" | "embedded" }) {
  const [copied, setCopied] = useState(false);
  const short = `${address.slice(0, 4)}...${address.slice(-4)}`;
  return (
    <SettingRow
      icon={Wallet}
      title={walletKind === "embedded" ? "Paydeck wallet" : "Linked wallet"}
      description={<span className="tabular-nums">{short}</span>}
      control={
        <button
          type="button"
          aria-label={copied ? "Wallet address copied" : "Copy wallet address"}
          onClick={async () => {
            if ((await copyText(address, navigator.clipboard)) === "copied") {
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            }
          }}
          className="inline-flex size-11 items-center justify-center rounded-lg text-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          {copied ? <Check className="size-4 text-primary" aria-hidden /> : <Copy className="size-4" aria-hidden />}
        </button>
      }
    />
  );
}
