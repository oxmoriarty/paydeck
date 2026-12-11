import { NextResponse, type NextRequest } from "next/server";
import { parseReturnTo, signupUrlFor } from "@/lib/auth/return-to";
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
  if (code) {
    const supabase = await sessionClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) return NextResponse.redirect(`${origin}${next}`);
  }
  return NextResponse.redirect(`${origin}/login?error=link`);
}
