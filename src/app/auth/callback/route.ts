import { NextResponse, type NextRequest } from "next/server";
import { classifyCallbackError } from "@/lib/auth/callback-failure";
import { parseReturnTo, signupUrlFor } from "@/lib/auth/return-to";
import { logInfo } from "@/lib/log";
import { sessionClient } from "@/lib/supabase/server";

// Email confirmation and password reset links land here with a one time code.
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  // Only allowlisted internal destinations. The fixed password reset step is the one extra route.
  // A destination goes through /signup, which sends the person on once the account is complete.
  const nextParam = searchParams.get("next");
  const dest = parseReturnTo(nextParam);
  const next = nextParam === "/reset-password/update" ? nextParam : dest ? signupUrlFor(dest) : "/signup";
  let failure: "browser" | "link" = "link";
  if (code) {
    try {
      const supabase = await sessionClient();
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (!error) return NextResponse.redirect(`${origin}${next}`);
      failure = classifyCallbackError(error);
    } catch (e) {
      failure = classifyCallbackError(e);
    }
    // An expected outcome (expired link, other browser), not an unhandled error. Codes only.
    logInfo("auth_callback_rejected", { reason: failure });
  }
  return NextResponse.redirect(`${origin}/login?error=${failure === "browser" ? "browser" : "link"}`);
}
