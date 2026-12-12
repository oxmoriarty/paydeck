import { preferencesSchema } from "@/lib/account/preferences";
import { errors, json, sameOrigin } from "@/lib/api/respond";
import { serverEnv } from "@/lib/env";
import { preferenceStore } from "@/server/account";
import { onboardingState } from "@/server/services/onboarding";
import { currentUser } from "@/server/services/session";

export const dynamic = "force-dynamic";

/** The signed in account's preferences. Currently the preferred display currency. */
export async function GET() {
  const user = await currentUser();
  if (!user) return errors.unauthorized();
  const state = await onboardingState(user);
  if (state.stage !== "complete") return errors.forbidden();
  try {
    return json({ currency: await preferenceStore().getCurrency(user.id) });
  } catch {
    return errors.server();
  }
}

/** Updates the preferred currency. The code is validated against the supported list on the server. */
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
    const outcome = await preferenceStore().setCurrency(user.id, parsed.data.currency);
    if (outcome !== "updated") return errors.badRequest();
    return json({ currency: parsed.data.currency });
  } catch {
    return errors.server();
  }
}
