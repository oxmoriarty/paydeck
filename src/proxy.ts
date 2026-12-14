import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isAuthCallbackPath } from "@/lib/auth/callback-failure";
import { isAuthConfirmPath } from "@/lib/auth/confirm";
import { isProtectedPath, loginUrlFor, parseReturnTo } from "@/lib/auth/return-to";
import { embeddedConfig } from "@/lib/embedded/config";
import { buildCsp, newNonce } from "@/lib/security/csp";

// Refreshes the Supabase session cookie and gates the signed in application area.
// Authorization is still enforced again in every route handler and by RLS.
export async function proxy(request: NextRequest) {
  const nonce = newNonce();
  const embedded = embeddedConfig(process.env);
  const csp = buildCsp({
    nonce,
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
    isDev: process.env.NODE_ENV !== "production",
    // Openfort hosts are allowed only when embedded wallets are enabled by their variables.
    ...(embedded.enabled ? { openfort: { browserRpcUrl: embedded.browserRpcUrl, cluster: embedded.cluster } } : {}),
  });
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  // Validated destination for server components that must send a person to login or signup and back.
  requestHeaders.delete("x-return-to");
  const returnTo = parseReturnTo(`${request.nextUrl.pathname}${request.nextUrl.search}`);
  if (returnTo) requestHeaders.set("x-return-to", returnTo);
  requestHeaders.set("content-security-policy", csp);
  const next = () => {
    const res = NextResponse.next({ request: { headers: requestHeaders } });
    res.headers.set("Content-Security-Policy", csp);
    return res;
  };
  let response = next();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) return response;

  const supabase = createServerClient(url, anon, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (items) => {
        for (const { name, value } of items) request.cookies.set(name, value);
        requestHeaders.set("cookie", request.headers.get("cookie") ?? "");
        response = next();
        for (const { name, value, options } of items) response.cookies.set(name, value, options);
      },
    },
  });

  // The one time code on /auth/callback and the token hash on /auth/confirm are used by the route. Refreshing a stale session first would
  // fail with refresh_token_not_found, so the callback path skips the refresh.
  if (isAuthCallbackPath(request.nextUrl.pathname) || isAuthConfirmPath(request.nextUrl.pathname)) return response;

  let user: unknown = null;
  try {
    user = (await supabase.auth.getUser()).data.user;
  } catch {
    // A stale or revoked refresh token means signed out, never a failed request.
  }
  if (!user && isProtectedPath(request.nextUrl.pathname)) {
    // The destination is validated against an allowlist and returned after login. Nothing else is carried.
    const login = new URL(loginUrlFor(request.nextUrl.pathname, request.nextUrl.search), request.url);
    const redirect = NextResponse.redirect(login);
    redirect.headers.set("Content-Security-Policy", csp);
    return redirect;
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
