import { describe, expect, it } from "vitest";
import { recoveryRequestedEmail, sendSecurityEmail, smtpConfigured } from "@/lib/notify/security-email";
import { challengeRequestSchema } from "@/lib/validation/schemas";

const addr = "11111111111111111111111111111111";

describe("security email", () => {
  it("reports not_configured and never sent when SMTP is missing or partial", async () => {
    const mail = recoveryRequestedEmail({ to: "a@example.test", newAddress: addr, completesAt: "2030-01-01T00:00:00Z", merchantReview: false });
    expect(await sendSecurityEmail(mail, {} as NodeJS.ProcessEnv)).toBe("not_configured");
    expect(await sendSecurityEmail(mail, { SMTP_HOST: "smtp.example.test" } as unknown as NodeJS.ProcessEnv)).toBe("not_configured");
    expect(smtpConfigured({ SMTP_HOST: "h", SMTP_USER: "u", SMTP_PASS: "p", SMTP_FROM: "f" } as unknown as NodeJS.ProcessEnv)).toBe(true);
  });

  it("mentions the cooldown and the cancel path", () => {
    const mail = recoveryRequestedEmail({ to: "a@example.test", newAddress: addr, completesAt: "2030-01-01T00:00:00Z", merchantReview: true });
    expect(mail.text).toContain("48 hour");
    expect(mail.text).toContain("cancel");
    expect(mail.text).toContain("24 hours longer");
    expect(mail.text).toContain("administrator review");
  });
});

describe("challenge purposes", () => {
  it("no longer accepts the single signature wallet-link purpose", () => {
    expect(challengeRequestSchema.safeParse({ walletAddress: addr, purpose: "wallet-link" }).success).toBe(false);
    for (const purpose of ["wallet-replace-old", "wallet-replace-new", "wallet-recovery"]) {
      expect(challengeRequestSchema.safeParse({ walletAddress: addr, purpose }).success).toBe(true);
    }
  });
});
