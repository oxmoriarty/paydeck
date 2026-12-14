import nodemailer from "nodemailer";

/**
 * Security notification email. Paydeck sends these over SMTP only when SMTP_HOST, SMTP_USER, SMTP_PASS
 * and SMTP_FROM are all set. Supabase Auth email settings are not readable by the app and are not used
 * here. When SMTP is not configured the result is "not_configured" and callers must say so, never
 * claim the email was delivered. "sent" means the SMTP server accepted the message, not that the
 * recipient read it.
 */
export type NotifyStatus = "sent" | "not_configured" | "failed";

export type SecurityEmail = { to: string; subject: string; text: string };

export function smtpConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS && env.SMTP_FROM);
}

export async function sendSecurityEmail(mail: SecurityEmail, env: NodeJS.ProcessEnv = process.env): Promise<NotifyStatus> {
  if (!smtpConfigured(env)) return "not_configured";
  try {
    const port = Number(env.SMTP_PORT ?? 465);
    const transport = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
    });
    await transport.sendMail({ from: env.SMTP_FROM, to: mail.to, subject: mail.subject, text: mail.text });
    return "sent";
  } catch {
    return "failed";
  }
}

const shortAddr = (a: string) => `${a.slice(0, 4)}...${a.slice(-4)}`;

export function recoveryRequestedEmail(args: { to: string; newAddress: string; completesAt: string; merchantReview: boolean }): SecurityEmail {
  return {
    to: args.to,
    subject: "Paydeck: wallet recovery requested",
    text: [
      `A request was made to replace the wallet on your Paydeck account with ${shortAddr(args.newAddress)}.`,
      `Nothing changes before ${args.completesAt} (48 hour waiting period). The change is applied by a scheduled job, so it can take up to 24 hours longer.`,
      args.merchantReview ? "Because this is a merchant account, an administrator review is also required." : "",
      "If this was not you, sign in and cancel the request in Settings, then change your password.",
    ].filter(Boolean).join("\n"),
  };
}

export function recoveryCompletedEmail(args: { to: string; newAddress: string }): SecurityEmail {
  return {
    to: args.to,
    subject: "Paydeck: wallet replaced",
    text: [
      `The wallet on your Paydeck account was replaced with ${shortAddr(args.newAddress)} after a recovery request.`,
      "All sessions were signed out. Past payments keep their original wallet.",
      "If this was not you, contact support immediately.",
    ].join("\n"),
  };
}

export function passkeyResetRequestedEmail(args: { to: string; completesAt: string }): SecurityEmail {
  return {
    to: args.to,
    subject: "Paydeck: passkey check reset requested",
    text: [
      "A request was made to turn off the passkey check at Send on your Paydeck account, because the passkey is not available.",
      `The check stays on until ${args.completesAt} (48 hour waiting period). The change is applied by a scheduled job or when you open Settings after that time, so it can take up to 24 hours longer.`,
      "If this was not you, sign in and cancel the reset in Settings, then change your password.",
    ].join("\n"),
  };
}

export function passkeyResetCompletedEmail(args: { to: string }): SecurityEmail {
  return {
    to: args.to,
    subject: "Paydeck: passkey check turned off",
    text: [
      "The passkey check at Send on your Paydeck account was turned off after a reset request, and the stored passkey was removed.",
      "Nothing else changed. You can turn the check on again in Settings with a new passkey.",
      "If this was not you, contact support immediately.",
    ].join("\n"),
  };
}

export function passwordChangedEmail(args: { to: string; resetUrl: string }): SecurityEmail {
  return {
    to: args.to,
    subject: "Paydeck: your password was changed",
    text: [
      "Your Paydeck password was changed. If this wasn't you, reset your password now and check your account.",
      args.resetUrl,
    ].join("\n"),
  };
}
