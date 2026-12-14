import { NextResponse, type NextRequest } from "next/server";
import { classifyCallbackError } from "@/lib/auth/callback-failure";
import { confirmDestination, parseConfirmParams } from "@/lib/auth/confirm";
import { logInfo } from "@/lib/log";
import { sessionClient } from "@/lib/supabase/server";

// Email links (password reset, sign up confirmation) land here with a token hash. verifyOtp needs nothing
// stored in the requesting browser, so the link works on any device. A link that still carries a PKCE
// `code` (an email sent with the old template) is exchanged as /auth/callback does and only works on the
// device that asked for it.
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const params = parseConfirmParams(searchParams);
  let failure: "browser" | "link" = "link";
  try {
    const supabase = await sessionClient();
    if (params.kind === "otp") {
      const { error } = await supabase.auth.verifyOtp({ token_hash: params.tokenHash, type: params.type });
      if (!error) return NextResponse.redirect(`${origin}${confirmDestination(params.type, searchParams.get("next"))}`);
    } else if (params.kind === "code") {
      const { error } = await supabase.auth.exchangeCodeForSession(params.code);
      if (!error) return NextResponse.redirect(`${origin}${confirmDestination("code", searchParams.get("next"))}`);
      failure = classifyCallbackError(error);
    }
  } catch (e) {
    failure = classifyCallbackError(e);
  }
  // An expected outcome (expired, used or malformed link), not an unhandled error. Codes only.
  logInfo("auth_confirm_rejected", { reason: params.kind === "invalid" ? "invalid" : failure });
  return NextResponse.redirect(`${origin}/login?error=${failure}`);
}
