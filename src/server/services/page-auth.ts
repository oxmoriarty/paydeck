import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { loginUrlFor, signupUrlFor } from "@/lib/auth/return-to";
import { onboardingState } from "./onboarding";
import { currentUser } from "./session";

/** For signed in pages. Redirects to login or onboarding until the account is complete. */
export async function requireAccount() {
  const user = await currentUser();
  // x-return-to is set by the proxy and already validated. It is validated again here.
  const here = (await headers()).get("x-return-to") ?? "/app";
  if (!user) redirect(loginUrlFor(here, ""));
  const state = await onboardingState(user);
  if (state.stage !== "complete") redirect(signupUrlFor(here));
  return { user, state };
}

export async function requireMerchant() {
  const ctx = await requireAccount();
  if (ctx.state.accountType !== "merchant") redirect("/app");
  return ctx;
}
