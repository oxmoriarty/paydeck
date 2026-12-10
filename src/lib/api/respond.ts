import { NextResponse } from "next/server";

export function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export const errors = {
  badRequest: () => json({ error: "invalid_request", message: "The request is not valid." }, 400),
  unauthorized: () => json({ error: "unauthorized", message: "Sign in to continue." }, 401),
  forbidden: () => json({ error: "forbidden", message: "You cannot do that." }, 403),
  rateLimited: () => json({ error: "rate_limited", message: "Too many attempts. Try again later." }, 429),
  server: () => json({ error: "server_error", message: "Something went wrong. Try again." }, 500),
};

/** Rejects cross site browser mutations. Same origin fetches send a matching Origin header. */
export function sameOrigin(request: Request, appUrl: string): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(appUrl).origin;
  } catch {
    return false;
  }
}
