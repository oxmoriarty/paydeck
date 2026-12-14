"use client";

import { useRouter } from "next/navigation";
import { LogOut } from "lucide-react";
import { Button } from "@/components/ui";
import { EmbeddedMount } from "@/features/embedded/embedded-mount";
import { getEmbeddedApi } from "@/features/embedded/bridge";
import { browserFlowStore, browserProofStash } from "@/features/wallet/deeplink/start-flow";

export function LogoutButton({ link = false, label = "Log out", iconOnly = false }: { link?: boolean; label?: string; iconOnly?: boolean }) {
  const router = useRouter();
  return (
    <>
      <EmbeddedMount />
      <Button
      variant="secondary"
      className={link ? "!min-h-11 !border-0 !bg-transparent !text-muted hover:!text-fg" : undefined}
      onClick={async () => {
        // Drop any unfinished wallet app flow records and the replace proof from this device.
        browserFlowStore()?.clearAll();
        browserProofStash()?.clear();
        // End the Openfort session on this device too (only present for an embedded wallet account).
        await getEmbeddedApi()?.signOut().catch(() => undefined);
        await fetch("/api/auth/logout", { method: "POST" });
        router.replace("/login");
        router.refresh();
      }}
    >
      {(!link || iconOnly) && <LogOut className="size-4" aria-hidden />}
      {iconOnly ? <span className="sr-only">{label}</span> : label}
      </Button>
    </>
  );
}
