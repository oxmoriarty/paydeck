"use client";

import { useRouter } from "next/navigation";
import { LogOut } from "lucide-react";
import { Button } from "@/components/ui";
import { browserFlowStore, browserProofStash } from "@/features/wallet/deeplink/start-flow";

export function LogoutButton() {
  const router = useRouter();
  return (
    <Button
      variant="secondary"
      onClick={async () => {
        // Drop any unfinished wallet app flow records and the replace proof from this device.
        browserFlowStore()?.clearAll();
        browserProofStash()?.clear();
        await fetch("/api/auth/logout", { method: "POST" });
        router.replace("/login");
        router.refresh();
      }}
    >
      <LogOut className="size-4" aria-hidden />
      Log out
    </Button>
  );
}
