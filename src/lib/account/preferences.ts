import { z } from "zod";
import { FIAT, type Fiat } from "../market/fx";
import type { DbRpc } from "../payments/store";

/** The currency every account starts with, and the fallback when no account value exists. */
export const DEFAULT_CURRENCY: Fiat = "USD";

/** What the recipient gets when the payer pays with a token other than USDC. */
export const RECIPIENT_GETS = ["send_as_is", "convert_usdc"] as const;
export type RecipientGets = (typeof RECIPIENT_GETS)[number];
/** The default for every account, and the fallback when the stored value is missing (for example the migration is not applied). */
export const DEFAULT_RECIPIENT_GETS: RecipientGets = "send_as_is";

export function isRecipientGets(value: unknown): value is RecipientGets {
  return typeof value === "string" && (RECIPIENT_GETS as readonly string[]).includes(value);
}

/**
 * Validates against the supported lists. Unknown fields are rejected and at least one preference must be present.
 */
export const preferencesSchema = z
  .object({ currency: z.enum(FIAT).optional(), recipientGets: z.enum(RECIPIENT_GETS).optional() })
  .strict()
  .refine((v) => v.currency !== undefined || v.recipientGets !== undefined, { message: "Provide a preference." });

export function isSupportedCurrency(value: unknown): value is Fiat {
  return typeof value === "string" && (FIAT as readonly string[]).includes(value);
}

export type SetCurrencyOutcome = "updated" | "invalid_currency" | "not_found";
export type SetRecipientGetsOutcome = "updated" | "invalid_value" | "not_found" | "unavailable";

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

  /**
   * The account's default for what the recipient gets. Send as is when the stored value is missing or unrecognised,
   * and also when the read fails because the migration that adds it has not been applied yet.
   */
  async getRecipientGets(userId: string): Promise<RecipientGets> {
    try {
      const v = await this.rpc("get_recipient_gets_default", { p_user: userId });
      return isRecipientGets(v) ? v : DEFAULT_RECIPIENT_GETS;
    } catch {
      return DEFAULT_RECIPIENT_GETS;
    }
  }

  /** True when the database can store the preference (the migration is applied). Used to hide the Settings control otherwise. */
  async recipientGetsAvailable(userId: string): Promise<boolean> {
    try {
      const v = await this.rpc("get_recipient_gets_default", { p_user: userId });
      return isRecipientGets(v);
    } catch {
      return false;
    }
  }

  async setRecipientGets(userId: string, value: string): Promise<SetRecipientGetsOutcome> {
    if (!isRecipientGets(value)) return "invalid_value";
    try {
      const r = (await this.rpc("set_recipient_gets_default", { p_user: userId, p_value: value })) as { outcome: SetRecipientGetsOutcome };
      return r.outcome;
    } catch {
      return "unavailable";
    }
  }
}
