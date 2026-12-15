import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { User } from "@supabase/supabase-js";
import { loginUrlFor, signupUrlFor } from "@/lib/auth/return-to";
import { onboardingState } from "./onboarding";
import { currentUser } from "./session";

/** Once per request for a given user, so the layout and the page do not repeat the queries. */
const onboardingFor = cache((_userId: string, user: User) => onboardingState(user));

/** For signed in pages. Redirects to login or onboarding until the account is complete. */
export async function requireAccount() {
  const user = await currentUser();
  // x-return-to is set by the proxy and already validated. It is validated again here.
  const here = (await headers()).get("x-return-to") ?? "/app";
  if (!user) redirect(loginUrlFor(here, ""));
  const state = await onboardingFor(user.id, user);
  if (state.stage !== "complete") redirect(signupUrlFor(here));
  return { user, state };
}

export async function requireMerchant() {
  const ctx = await requireAccount();
  if (ctx.state.accountType !== "merchant") redirect("/app");
  return ctx;
}
