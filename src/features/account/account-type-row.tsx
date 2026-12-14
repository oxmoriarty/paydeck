"use client";

import { useState } from "react";
import { Store } from "lucide-react";
import { Button } from "@/components/ui";
import { SettingRow } from "./setting-row";
import { UpgradeForm } from "./upgrade-form";

/** Personal accounts get a "Switch to Merchant" action that opens the upgrade form (with its confirmation). Merchants have none. */
export function AccountTypeRow({ accountType }: { accountType: "personal" | "merchant" }) {
  const [open, setOpen] = useState(false);
  const personal = accountType === "personal";
  return (
    <SettingRow
      icon={Store}
      title="Account type"
      description={personal ? "Personal" : "Merchant"}
      control={
        personal ? (
          <Button variant="secondary" aria-expanded={open} aria-controls="switch-merchant" onClick={() => setOpen(!open)}>
            {open ? "Close" : "Switch to Merchant"}
          </Button>
        ) : undefined
      }
      below={
        personal && open ? (
          <div id="switch-merchant" className="rounded-xl border border-border p-3">
            <UpgradeForm />
          </div>
        ) : undefined
      }
    />
  );
}
