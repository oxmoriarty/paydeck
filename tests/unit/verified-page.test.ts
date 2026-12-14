import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import VerifiedPage from "@/app/auth/verified/page";

const html = async (result?: string) => renderToStaticMarkup(await VerifiedPage({ searchParams: Promise.resolve({ result }) }));

describe("/auth/verified", () => {
  it("shows the verified message and a Continue here link", async () => {
    const h = await html();
    expect(h).toContain("Email verified");
    expect(h).toContain("tap I&#x27;ve verified");
    expect(h).toContain('href="/login"');
    expect(h).toContain("Continue here");
  });

  it("an already used link does not claim the email is verified", async () => {
    const h = await html("used");
    expect(h).toContain("This link was already used.");
    expect(h).not.toContain("Email verified");
  });

  it("any other value shows the plain verified page", async () => {
    expect(await html("x")).toContain("Email verified");
  });
});
