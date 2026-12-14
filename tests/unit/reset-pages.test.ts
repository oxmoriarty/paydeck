import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const form = read("src/features/auth/reset-form.tsx");
const request = form.slice(form.indexOf("export function ResetRequestForm"), form.indexOf("export function UpdatePasswordForm"));
const update = form.slice(form.indexOf("export function UpdatePasswordForm"));
const shell = read("src/components/auth-shell.tsx");
const updatePage = read("src/app/reset-password/update/page.tsx");

describe("reset request page", () => {
  it("has the heading, email field, submit button and back link only", () => {
    expect(request).toContain("Reset your password");
    expect(request).toMatch(/id="email" label="Email" type="email" autoComplete="email"/);
    expect(request).toMatch(/<Button type="submit"[^>]*>Send reset link<\/Button>/);
    expect(request).toContain('href="/login"');
    expect(request).toContain("Back to log in");
    expect(request).not.toContain("If an account exists");
    expect(request).not.toContain("Card>");
  });
  it("shows a short confirmation with the email, the same whether or not the account exists", () => {
    expect(request).toContain("if (sent)");
    expect(request).toContain("Check your email");
    expect(request).toContain("email.trim()");
    expect(request).toContain("setSent(true)");
  });
});

describe("new password page", () => {
  it("has the heading, password field, submit button, email row and log out", () => {
    expect(update).toContain("Set a new password");
    expect(update).toMatch(/id="password" label="New password" type="password" autoComplete="new-password"/);
    expect(update).toMatch(/<Button type="submit"[^>]*>Save password<\/Button>/);
    expect(update).toContain("<EmailRow email={email} />");
    expect(update).toContain("<LogoutButton link />");
    expect(update).not.toContain("At least 10 characters.");
    expect(update).not.toContain("Choose a new password");
  });
  it("keeps the behavior", () => {
    expect(update).toContain("password.length < 10");
    expect(update).toContain('scope: "others"');
    expect(update).toContain("/api/account/password-changed");
    expect(update).toContain('router.replace("/app")');
    expect(updatePage).toContain('redirect("/login?error=link")');
    expect(updatePage).toContain("email={user.email");
  });
});

describe("card shell", () => {
  it("is a bottom sheet on phones and a centered card from 768px, not a modal", () => {
    expect(shell).toContain("items-end");
    expect(shell).toContain("md:items-center");
    expect(shell).toContain("rounded-t-3xl");
    expect(shell).toContain("md:rounded-xl");
    expect(shell).not.toContain('role="dialog"');
    expect(read("src/app/globals.css")).toContain("prefers-reduced-motion");
  });
});
