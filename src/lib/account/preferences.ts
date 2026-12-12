import { z } from "zod";
import { FIAT, type Fiat } from "../market/fx";
import type { DbRpc } from "../payments/store";

/** The currency every account starts with, and the fallback when no account value exists. */
export const DEFAULT_CURRENCY: Fiat = "USD";

/** Validates against the currency list Paydeck supports. Unknown fields are rejected. */
export const preferencesSchema = z.object({ currency: z.enum(FIAT) }).strict();

export function isSupportedCurrency(value: unknown): value is Fiat {
  return typeof value === "string" && (FIAT as readonly string[]).includes(value);
}

export type SetCurrencyOutcome = "updated" | "invalid_currency" | "not_found";

/** Thin typed wrapper over the preferred currency SQL functions. The database re-validates the code. */
export class PreferenceStore {
  constructor(private rpc: DbRpc) {}

  /** The account's preferred currency. USD when the stored value is missing or unrecognised. */
  async getCurrency(userId: string): Promise<Fiat> {
    const v = await this.rpc("get_preferred_currency", { p_user: userId });
    return isSupportedCurrency(v) ? v : DEFAULT_CURRENCY;
  }

  async setCurrency(userId: string, currency: string): Promise<SetCurrencyOutcome> {
    if (!isSupportedCurrency(currency)) return "invalid_currency";
    const r = (await this.rpc("set_preferred_currency", { p_user: userId, p_currency: currency })) as { outcome: SetCurrencyOutcome };
    return r.outcome;
  }
}
