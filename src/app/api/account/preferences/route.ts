import { preferencesSchema } from "@/lib/account/preferences";
import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { preferenceStore } from "@/server/account";
import { onboardingState } from "@/server/services/onboarding";
import { currentUser } from "@/server/services/session";

export const dynamic = "force-dynamic";

/**
 * The signed in account's preferences: the display currency and what the recipient gets when the payer
 * pays with a token other than USDC (send_as_is unless saved otherwise, or the column does not exist yet).
 */
export async function GET() {
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  const state = await onboardingState(user);
  if (state.stage !== "complete") return errors.forbidden();
  try {
    const store = preferenceStore();
    const [currency, recipientGets] = await Promise.all([store.getCurrency(user.id), store.getRecipientGets(user.id)]);
    return json({ currency, recipientGets });
  } catch {
    return errors.server();
  }
}

/** Updates the preferred currency and/or the recipient-gets default. Values are validated against the supported lists on the server. */
export async function PATCH(request: Request) {
  const env = serverEnv();
  if (!sameOrigin(request, env.NEXT_PUBLIC_APP_URL)) return errors.forbidden();
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  const parsed = preferencesSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  const state = await onboardingState(user);
  if (state.stage !== "complete") return errors.forbidden();
  try {
    const store = preferenceStore();
    const body: { currency?: string; recipientGets?: string } = {};
    if (parsed.data.currency !== undefined) {
      if ((await store.setCurrency(user.id, parsed.data.currency)) !== "updated") return errors.badRequest();
      body.currency = parsed.data.currency;
    }
    if (parsed.data.recipientGets !== undefined) {
      const outcome = await store.setRecipientGets(user.id, parsed.data.recipientGets);
      // Before the migration is applied there is nowhere to save it. Nothing breaks: send as is stays the default.
      if (outcome === "unavailable") return json({ error: "unavailable", message: "This setting is not available yet." }, 503);
      if (outcome !== "updated") return errors.badRequest();
      body.recipientGets = parsed.data.recipientGets;
    }
    return json(body);
  } catch {
    return errors.server();
  }
}
