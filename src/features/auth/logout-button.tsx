"use client";

import { useRouter } from "next/navigation";
import { LogOut } from "lucide-react";
import { Button } from "@/components/ui";
import { EmbeddedMount } from "@/features/embedded/embedded-mount";
import { getEmbeddedApi } from "@/features/embedded/bridge";
import { browserFlowStore, browserProofStash } from "@/features/wallet/deeplink/start-flow";

export function LogoutButton() {
  const router = useRouter();
  return (
    <>
      <EmbeddedMount />
      <Button
      variant="secondary"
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
      <LogOut className="size-4" aria-hidden />
      Log out
      </Button>
    </>
  );
}
