"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AtSign, Briefcase, ChevronRight, Mail, User } from "lucide-react";
import { Button, Notice } from "@/components/ui";
import { AUTH_CONTROL, AuthField, AuthShell, CardShell, IconCircle, IconTile, OrDivider } from "@/components/auth-shell";
import { OnboardingStepper } from "@/components/onboarding-stepper";
import { LogoutButton } from "@/features/auth/logout-button";
import { LoginWallets } from "@/features/auth/login-wallets";
import { loginUrlFor } from "@/lib/auth/return-to";
import {
  forgetSignupEmail,
  NOT_VERIFIED_MESSAGE,
  recallSignupEmail,
  rememberSignupEmail,
  signInAfterVerify,
  VERIFY_SIGNIN_FAILED_MESSAGE,
} from "@/lib/auth/verify-signin";
import { browserClient } from "@/lib/supabase/browser";
import { EmbeddedMount } from "@/features/embedded/embedded-mount";
import { waitForEmbeddedApi } from "@/features/embedded/bridge";
import { fetchEmbeddedInfo } from "@/features/embedded/info";
import { classifyEmbeddedError, EmbeddedQuotaError, embeddedErrorMessage } from "@/lib/embedded/errors";
import { browserFlowStore, browserStorage } from "@/features/wallet/deeplink/start-flow";
import { saveRememberedWallet } from "@/features/wallet/remembered-wallet";
import { checkUsername } from "@/lib/validation/username";
import {
  connectWallet,
  listWallets,
  onWalletsChange,
  signChallengeProof,
  type SolanaWallet,
} from "@/features/wallet/wallet-standard";

export type InitialStage = "account" | "verify_email" | "profile" | "wallet";

type AccountType = "personal" | "merchant";

async function postJson(path: string, body: unknown) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data } as { ok: boolean; status: number; data: Record<string, string> };
}

export function Onboarding({ initialStage, email, returnTo = "/app" }: { initialStage: InitialStage; email?: string; returnTo?: string }) {
  const router = useRouter();
  const [step, setStep] = useState(initialStage === "account" ? 0 : initialStage === "verify_email" ? 1 : initialStage === "profile" ? 2 : 4);
  const [pendingEmail, setPendingEmail] = useState(email ?? "");
  // The password typed at sign up stays in this tab's memory only. It is never stored or logged.
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState("");
  const [accountType, setAccountType] = useState<AccountType | null>(null);

  // After a reload on the device that started sign up, come back to the verify step (the email only, never the password).
  useEffect(() => {
    if (initialStage !== "account") return;
    const saved = recallSignupEmail(sessionStorage_());
    if (!saved) return;
    const t = setTimeout(() => {
      setPendingEmail(saved);
      setStep(1);
    }, 0);
    return () => clearTimeout(t);
  }, [initialStage]);

  // The first step is the plain sign up page with no stepper. Steps 1 to 4 share one card (bottom sheet on phones) with the stepper above it.
  if (step === 0) {
    return (
      <AuthShell>
        <AccountStep
          returnTo={returnTo}
          onDone={(e, p) => {
            rememberSignupEmail(sessionStorage_(), e);
            setPendingEmail(e);
            setPassword(p);
            setStep(1);
          }}
        />
      </AuthShell>
    );
  }

  return (
    <CardShell header={<OnboardingStepper current={step - 1} />} wide={step === 3}>
      {step === 1 && (
        <VerifyStep
          email={pendingEmail}
          password={password}
          onVerified={() => {
            setPassword("");
            forgetSignupEmail(sessionStorage_());
            // The server page recomputes the stage from the new session (key below), so the right step opens.
            router.refresh();
          }}
          returnTo={returnTo}
        />
      )}
      {step === 2 && <UsernameStep value={username} onChange={setUsername} onNext={() => setStep(3)} />}
      {step === 3 && (
        <TypeStep username={username} selected={accountType} onSelect={setAccountType} onBack={() => setStep(2)} onDone={() => setStep(4)} />
      )}
      {step === 4 && <WalletStep onDone={() => { browserFlowStore()?.clearAll(); router.replace(returnTo); }} />}
    </CardShell>
  );
}

function sessionStorage_(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function AccountStep({ onDone, returnTo }: { onDone: (email: string, password: string) => void; returnTo: string }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (password.length < 10) return setError("Use at least 10 characters for your password.");
    setLoading(true);
    const { error: err } = await browserClient().auth.signUp({
      email,
      password,
      options: { emailRedirectTo: `${window.location.origin}/auth/confirm?next=${encodeURIComponent(returnTo)}` },
    });
    setLoading(false);
    if (err) return setError("We could not create the account. Check your details and try again.");
    onDone(email, password);
  }

  return (
    <>
      <form onSubmit={submit} className="space-y-3" noValidate>
        <h1 className="pb-2 text-center text-2xl font-medium">Create your Paydeck account</h1>
        <AuthField id="email" label="Email" type="email" autoComplete="email" autoCapitalize="none" spellCheck={false} required value={email} onChange={(e) => setEmail(e.target.value)} />
        <AuthField id="password" label="Password (10+ characters)" type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <Notice tone="error">{error}</Notice>}
        <Button type="submit" loading={loading} className={`${AUTH_CONTROL} w-full`}>
          Create account
        </Button>
      </form>
      <p className="pt-2 text-center text-sm text-muted">
        Already have an account?{" "}
        <a className="inline-flex min-h-11 items-center text-accent underline" href={loginUrlFor(returnTo, "")}>
          Log in
        </a>
      </p>
    </>
  );
}

const LINK = "inline-flex min-h-11 items-center px-2 text-sm text-muted hover:text-fg";
const RESEND_WAIT_SECONDS = 60;

function VerifyStep({ email, password, onVerified, returnTo }: { email: string; password: string; onVerified: () => void; returnTo: string }) {
  const [typedEmail, setTypedEmail] = useState(email);
  const [typedPassword, setTypedPassword] = useState("");
  const [checking, setChecking] = useState(false);
  const [wait, setWait] = useState(0);
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  // With the password still in memory one tap signs in (Supabase refuses an unconfirmed address). Without it (after a reload) the person types it.
  async function check(e?: React.FormEvent) {
    e?.preventDefault();
    if (checking) return;
    const useEmail = password ? email : typedEmail;
    const usePassword = password || typedPassword;
    if (!useEmail || !usePassword) return setNote({ tone: "error", text: VERIFY_SIGNIN_FAILED_MESSAGE });
    setChecking(true);
    setNote(null);
    try {
      const result = await signInAfterVerify(browserClient().auth, useEmail, usePassword);
      if (result === "ok") return onVerified();
      setNote({ tone: "error", text: result === "not_verified" ? NOT_VERIFIED_MESSAGE : VERIFY_SIGNIN_FAILED_MESSAGE });
    } catch {
      setNote({ tone: "error", text: "Could not check. Try again." });
    } finally {
      setChecking(false);
    }
  }

  async function resend() {
    if (!email || sending || wait > 0) return;
    setSending(true);
    setNote(null);
    const { error } = await browserClient().auth.resend({
      type: "signup",
      email,
      options: { emailRedirectTo: `${window.location.origin}/auth/confirm?next=${encodeURIComponent(returnTo)}` },
    });
    setSending(false);
    if (error) return setNote({ tone: "error", text: "Could not send the mail. Try again soon." });
    setWait(RESEND_WAIT_SECONDS);
    setNote({ tone: "success", text: "Mail sent." });
  }

  return (
    <>
      <IconTile icon={Mail} />
      <h1 className="text-xl font-semibold">Check your email</h1>
      <p className="max-w-full text-sm text-muted">
        {email ? (
          <>
            We sent a link to <strong className="break-all font-semibold text-fg">{email}</strong>.
          </>
        ) : (
          "We sent you a link."
        )}
      </p>
      {password ? (
        <Button onClick={() => void check()} loading={checking} className={`${AUTH_CONTROL} w-full`}>
          I&apos;ve verified
        </Button>
      ) : (
        <form onSubmit={check} className="flex w-full flex-col gap-3 text-left" noValidate>
          <AuthField id="verify-email" label="Email" type="email" autoComplete="email" autoCapitalize="none" spellCheck={false} value={typedEmail} onChange={(e) => setTypedEmail(e.target.value)} />
          <AuthField id="verify-password" label="Password" type="password" autoComplete="current-password" value={typedPassword} onChange={(e) => setTypedPassword(e.target.value)} />
          <Button type="submit" loading={checking} className={`${AUTH_CONTROL} w-full`}>
            Continue
          </Button>
        </form>
      )}
      {note && (
        <p role={note.tone === "error" ? "alert" : "status"} className={`text-sm ${note.tone === "error" ? "text-danger" : "text-primary"}`}>
          {note.text}
        </p>
      )}
      <div className="flex w-full items-center justify-between">
        <button type="button" className={`${LINK} disabled:opacity-50`} disabled={!email || sending || wait > 0} onClick={resend}>
          Resend mail{wait > 0 ? ` (${wait}s)` : ""}
        </button>
        <LogoutButton link label="Cancel" />
      </div>
    </>
  );
}

function UsernameStep({ value, onChange, onNext }: { value: string; onChange: (v: string) => void; onNext: () => void }) {
  const [status, setStatus] = useState<"idle" | "checking" | "available" | "taken" | "invalid" | "error">("idle");
  const seq = useRef(0);

  useEffect(() => {
    if (!value) return;
    const check = checkUsername(value);
    const id = ++seq.current;
    if (!check.ok) {
      const t = setTimeout(() => seq.current === id && setStatus("invalid"), 0);
      return () => clearTimeout(t);
    }
    const t = setTimeout(async () => {
      setStatus("checking");
      try {
        const res = await fetch(`/api/onboarding/username-available?username=${encodeURIComponent(value)}`);
        if (seq.current !== id) return;
        if (!res.ok) return setStatus("error");
        const data = await res.json();
        setStatus(data.available ? "available" : "taken");
      } catch {
        if (seq.current === id) setStatus("error");
      }
    }, 350);
    return () => clearTimeout(t);
  }, [value]);

  const shown = value ? status : "idle";
  const message: Record<typeof status, string> = {
    idle: "",
    checking: "Checking.",
    available: "Available.",
    taken: "That username is not available.",
    invalid: "Use 3 to 20 letters, numbers or underscores.",
    error: "Could not check. Try again.",
  };
  const failed = shown === "taken" || shown === "invalid" || shown === "error";

  return (
    <>
      <IconCircle icon={AtSign} />
      <h1 className="text-xl font-semibold">Choose a username</h1>
      <form
        className="flex w-full flex-col gap-4 text-left"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (shown === "available") onNext();
        }}
      >
        <div>
          <AuthField
            id="username"
            label="Username"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            error={failed ? message[shown] : undefined}
          />
          <p role="status" className={`text-sm text-muted ${failed || !message[shown] ? "sr-only" : "mt-1.5"}`}>
            {failed ? "" : message[shown]}
          </p>
        </div>
        <Button type="submit" disabled={shown !== "available"} className={`${AUTH_CONTROL} w-full`}>
          Continue
        </Button>
      </form>
    </>
  );
}

const ACCOUNT_OPTIONS: Array<{ type: AccountType; title: string; text: string; Icon: typeof User }> = [
  { type: "personal", title: "Personal", text: "Send and receive payments.", Icon: User },
  { type: "merchant", title: "Merchant", text: "Get paid with invoices.", Icon: Briefcase },
];

function TypeStep(props: {
  username: string;
  selected: AccountType | null;
  onSelect: (t: AccountType) => void;
  onBack: () => void;
  onDone: () => void;
}) {
  const [businessName, setBusinessName] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  async function submit() {
    if (!props.selected) return;
    setError("");
    if (props.selected === "merchant" && !businessName.trim()) return setError("Enter your business name.");
    setLoading(true);
    const res = await postJson("/api/onboarding/profile", {
      username: props.username,
      accountType: props.selected,
      ...(props.selected === "merchant" ? { businessName } : {}),
    });
    setLoading(false);
    if (res.ok) return props.onDone();
    if (res.status === 409) return setError("That username was just taken. Go back and choose another.");
    setError(res.data.message ?? "Something went wrong. Try again.");
  }

  // Radio group keyboard behavior: arrows move the choice, Space or Enter on a focused option selects it (native button).
  function onKeyDown(e: React.KeyboardEvent, index: number) {
    const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (index + step + ACCOUNT_OPTIONS.length) % ACCOUNT_OPTIONS.length;
    props.onSelect(ACCOUNT_OPTIONS[next].type);
    refs.current[next]?.focus();
  }

  return (
    <>
      <h1 className="text-xl font-semibold">Choose an account type</h1>
      <p className="-mt-2 text-sm text-muted">You can upgrade later.</p>
      <div role="radiogroup" aria-label="Account type" className="flex w-full flex-col gap-3 text-left">
        {ACCOUNT_OPTIONS.map(({ type, title, text, Icon }, i) => {
          const checked = props.selected === type;
          return (
            <button
              key={type}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={checked || (!props.selected && i === 0) ? 0 : -1}
              onClick={() => props.onSelect(type)}
              onKeyDown={(e) => onKeyDown(e, i)}
              className={`relative flex min-h-16 w-full items-center gap-3 rounded-xl border bg-bg p-4 pr-10 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                checked ? "border-primary" : "border-border hover:border-muted"
              }`}
            >
              <Icon className="size-6 shrink-0 text-primary" aria-hidden />
              <span className="min-w-0">
                <span className="block font-semibold">{title}</span>
                <span className="block text-sm text-muted">{text}</span>
              </span>
              {checked && (
                <span className="absolute right-3 top-3 flex size-5 items-center justify-center rounded-full border-2 border-primary" aria-hidden>
                  <span className="size-2.5 rounded-full bg-primary" />
                </span>
              )}
            </button>
          );
        })}
      </div>
      {props.selected === "merchant" && (
        <div className="w-full text-left">
          <AuthField id="business" label="Business name" maxLength={120} value={businessName} onChange={(e) => setBusinessName(e.target.value)} />
        </div>
      )}
      {error && (
        <div className="w-full text-left">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
      <Button onClick={submit} disabled={!props.selected} loading={loading} className={`${AUTH_CONTROL} w-full`}>
        Continue
        <ChevronRight className="size-4" aria-hidden />
      </Button>
      <button type="button" className={LINK} onClick={props.onBack}>
        Back
      </button>
    </>
  );
}

export function WalletStep({ onDone }: { onDone: () => void }) {
  const [wallets, setWallets] = useState<SolanaWallet[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  // Embedded wallets (Openfort). Off unless the server says so; nothing below changes when it is off.
  const [embeddedOn, setEmbeddedOn] = useState(false);
  const [creating, setCreating] = useState(false);
  const [showConnect, setShowConnect] = useState(false);
  const [offerPassword, setOfferPassword] = useState(false);

  const refresh = useCallback(() => setWallets(listWallets()), []);
  useEffect(() => {
    let live = true;
    void fetchEmbeddedInfo().then((i) => live && setEmbeddedOn(i.enabled));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    const t = setTimeout(refresh, 0);
    const off = onWalletsChange(refresh);
    return () => {
      clearTimeout(t);
      off();
    };
  }, [refresh]);

  async function link(wallet: SolanaWallet) {
    setError("");
    setBusy(wallet.name);
    try {
      const { address, account } = await connectWallet(wallet);
      const challenge = await postJson("/api/wallet/challenge", { walletAddress: address, purpose: "signup" });
      if (!challenge.ok) throw new Error(challenge.data.message ?? "Could not start verification.");
      const signed = await signChallengeProof(wallet, account, challenge.data.message);
      const verified = await postJson("/api/wallet/verify", {
        walletAddress: address,
        challengeId: challenge.data.challengeId,
        nonce: challenge.data.nonce,
        ...signed,
        walletName: wallet.name,
      });
      if (!verified.ok) throw new Error(verified.data.message ?? "Wallet verification failed.");
      saveRememberedWallet(browserStorage(), { standardName: wallet.name, address });
      onDone();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Wallet connection was cancelled or failed. Try again.");
    } finally {
      setBusy(null);
    }
  }

  // Create a wallet: Openfort makes a Solana wallet for this account (passkey recovery by default, password when the
  // device has no passkey support), then it proves control with the same signed message as an external wallet.
  async function createEmbedded(recovery?: "password") {
    setError("");
    setOfferPassword(false);
    setBusy("embedded");
    setCreating(true);
    try {
      const api = await waitForEmbeddedApi(20000).catch(() => {
        throw new Error("We could not start your Paydeck wallet. Try again, or connect a wallet you already have.");
      });
      const address = api.address() ?? (await api.createWallet(recovery ? { recovery } : undefined));
      const challenge = await postJson("/api/wallet/challenge", { walletAddress: address, purpose: "signup" });
      if (!challenge.ok) throw new Error(challenge.data.message ?? "Could not start verification.");
      const signature = await api.signMessage(address, challenge.data.message);
      const verified = await postJson("/api/wallet/embedded/link", {
        walletAddress: address,
        challengeId: challenge.data.challengeId,
        nonce: challenge.data.nonce,
        signature,
      });
      if (!verified.ok) throw new Error(verified.data.message ?? "Wallet verification failed.");
      onDone();
    } catch (e) {
      setError(embeddedErrorMessage(e, "Wallet creation was cancelled or failed. Try again."));
      // Passkey recovery is the default. If it did not work, the person can choose a password instead (never automatic),
      // except when Openfort has stopped (402 or rate limit): then nothing is offered and nothing is retried.
      setOfferPassword(classifyEmbeddedError(e) !== "quota" && !(e instanceof EmbeddedQuotaError));
    } finally {
      setBusy(null);
    }
  }

  const showPicker = !embeddedOn || showConnect;

  return (
    <>
      {creating && <EmbeddedMount creating />}
      <h1 className="text-xl font-semibold">Connect your wallet</h1>
      <div className="flex w-full flex-col gap-4 text-left">
        {embeddedOn && (
          <>
            <Button variant="secondary" className={`${AUTH_CONTROL} w-full`} loading={busy === "embedded"} disabled={busy !== null} onClick={() => createEmbedded()}>
              Create a wallet
            </Button>
            <OrDivider />
            <Button variant="secondary" className={`${AUTH_CONTROL} w-full`} disabled={busy !== null} aria-expanded={showConnect} onClick={() => setShowConnect(true)}>
              Connect my wallet
            </Button>
          </>
        )}
        {showPicker && <LoginWallets detected={wallets} busy={busy !== null} returnTo="/app" purpose="link" onSignIn={link} onError={setError} />}
        {error && <Notice tone="error">{error}</Notice>}
        {offerPassword && embeddedOn && (
          <Button variant="secondary" className={`${AUTH_CONTROL} w-full`} disabled={busy !== null} onClick={() => createEmbedded("password")}>
            Create a wallet with a password instead
          </Button>
        )}
      </div>
    </>
  );
}
