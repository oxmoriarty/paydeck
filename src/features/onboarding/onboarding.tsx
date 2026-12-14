"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Briefcase, User, Wallet } from "lucide-react";
import { Button, Card, Field, Notice, PageShell, Stepper } from "@/components/ui";
import { AUTH_CONTROL, AuthField, AuthShell } from "@/components/auth-shell";
import { loginUrlFor } from "@/lib/auth/return-to";
import { browserClient } from "@/lib/supabase/browser";
import { EmbeddedMount } from "@/features/embedded/embedded-mount";
import { waitForEmbeddedApi } from "@/features/embedded/bridge";
import { fetchEmbeddedInfo } from "@/features/embedded/info";
import { classifyEmbeddedError, EmbeddedQuotaError, embeddedErrorMessage } from "@/lib/embedded/errors";
import { browserFlowStore, browserStorage } from "@/features/wallet/deeplink/start-flow";
import { saveRememberedWallet } from "@/features/wallet/remembered-wallet";
import { WalletPicker } from "@/features/wallet/wallet-picker";
import { checkUsername } from "@/lib/validation/username";
import {
  connectWallet,
  listWallets,
  onWalletsChange,
  signChallengeProof,
  type SolanaWallet,
} from "@/features/wallet/wallet-standard";

const STEPS = ["Account", "Verify email", "Username", "Account type", "Wallet"];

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
  const [username, setUsername] = useState("");
  const [accountType, setAccountType] = useState<AccountType | null>(null);

  // The first step is the plain sign up page. The later steps keep their own layout and progress list.
  if (step === 0) {
    return (
      <AuthShell>
        <AccountStep
          returnTo={returnTo}
          onDone={(e) => {
            setPendingEmail(e);
            setStep(1);
          }}
        />
      </AuthShell>
    );
  }

  return (
    <PageShell>
      <Card className="space-y-6">
      <Stepper steps={STEPS} current={step} />
      {step === 1 && <VerifyStep email={pendingEmail} onRefresh={() => router.refresh()} returnTo={returnTo} />}
      {step === 2 && (
        <UsernameStep
          value={username}
          onChange={setUsername}
          onNext={() => setStep(3)}
        />
      )}
      {step === 3 && (
        <TypeStep username={username} selected={accountType} onSelect={setAccountType} onBack={() => setStep(2)} onDone={() => setStep(4)} />
      )}
      {step === 4 && <WalletStep onDone={() => { browserFlowStore()?.clearAll(); router.replace(returnTo); }} />}
      </Card>
    </PageShell>
  );
}

function AccountStep({ onDone, returnTo }: { onDone: (email: string) => void; returnTo: string }) {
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
      options: { emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(returnTo)}` },
    });
    setLoading(false);
    if (err) return setError("We could not create the account. Check your details and try again.");
    onDone(email);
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

function VerifyStep({ email, onRefresh, returnTo }: { email: string; onRefresh: () => void; returnTo: string }) {
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Verify your email</h1>
      <p className="text-sm text-muted">
        {email ? `We sent a link to ${email}.` : "We sent you a link."} Open it to confirm your address. You cannot connect a wallet
        until your email is verified.
      </p>
      <div className="flex flex-wrap gap-3">
        <Button onClick={onRefresh}>I have verified my email</Button>
        <a className="inline-flex min-h-11 items-center text-sm text-accent underline" href={loginUrlFor(returnTo, "")}>
          Log in instead
        </a>
      </div>
    </div>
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
    idle: "3 to 20 letters, numbers or underscores.",
    checking: "Checking availability.",
    available: "Available.",
    taken: "That username is not available.",
    invalid: "Use 3 to 20 letters, numbers or underscores. Some names are reserved.",
    error: "Could not check availability. Try again.",
  };

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Choose a username</h1>
      <p className="text-sm text-muted">People pay you by username. Your wallet address stays out of sight.</p>
      <Field
        id="username"
        label="Username"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        error={shown === "taken" || shown === "invalid" || shown === "error" ? message[shown] : undefined}
        hint={shown === "taken" || shown === "invalid" || shown === "error" ? undefined : message[shown]}
      />
      <Button onClick={onNext} disabled={shown !== "available"} className="w-full">
        Continue
      </Button>
    </div>
  );
}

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

  const options: Array<{ type: AccountType; title: string; text: string; Icon: typeof User }> = [
    { type: "personal", title: "Personal", text: "Pay people and receive payments by username.", Icon: User },
    { type: "merchant", title: "Merchant", text: "Create invoices and accept payments from customers.", Icon: Briefcase },
  ];

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Choose an account type</h1>
      <div role="radiogroup" aria-label="Account type" className="grid gap-3 sm:grid-cols-2">
        {options.map(({ type, title, text, Icon }) => (
          <button
            key={type}
            type="button"
            role="radio"
            aria-checked={props.selected === type}
            onClick={() => props.onSelect(type)}
            className={`min-h-11 rounded-xl border p-4 text-left transition-colors ${
              props.selected === type ? "border-primary bg-bg" : "border-border bg-bg hover:border-muted"
            }`}
          >
            <Icon className="mb-2 size-5 text-accent" aria-hidden />
            <div className="font-semibold">{title}</div>
            <div className="text-sm text-muted">{text}</div>
          </button>
        ))}
      </div>
      {props.selected === "merchant" && (
        <Field id="business" label="Business name" value={businessName} maxLength={120} onChange={(e) => setBusinessName(e.target.value)} />
      )}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex gap-3">
        <Button variant="secondary" onClick={props.onBack}>
          Back
        </Button>
        <Button onClick={submit} disabled={!props.selected} loading={loading} className="flex-1">
          Continue
        </Button>
      </div>
    </div>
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
    <div className="space-y-4">
      {creating && <EmbeddedMount creating />}
      <h1 className="text-2xl font-semibold">{embeddedOn ? "Set up your wallet" : "Connect your wallet"}</h1>
      <p className="text-sm text-muted">
        {embeddedOn
          ? "Your wallet receives your payments directly. Create a new wallet in Paydeck, or connect one you already have. You sign one message to prove you control the wallet. It does not move any funds."
          : "Your wallet receives your USDC payments directly. Paydeck never holds your funds or sees your keys. You sign one message to prove you control this wallet. It does not move any funds."}
      </p>
      {embeddedOn && (
        <div className="space-y-3">
          <Button variant="secondary" className="w-full" loading={busy === "embedded"} disabled={busy !== null} onClick={() => createEmbedded()}>
            Create a wallet
          </Button>
          <div className="flex items-center gap-3 text-sm text-muted" role="separator" aria-label="or">
            <span className="h-px flex-1 bg-border" aria-hidden />
            OR
            <span className="h-px flex-1 bg-border" aria-hidden />
          </div>
          <Button variant="secondary" className="w-full" disabled={busy !== null} aria-expanded={showConnect} onClick={() => setShowConnect(true)}>
            Connect my wallet
          </Button>
        </div>
      )}
      {!showPicker ? null : wallets.length === 0 ? (
        <WalletPicker detected={wallets} deeplink={{ purpose: "link", returnPath: "/app" }} />
      ) : (
        <ul className="space-y-2">
          {wallets.map((w) => (
            <li key={w.name}>
              <Button variant="secondary" className="w-full justify-start" loading={busy === w.name} disabled={busy !== null} onClick={() => link(w)}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {w.icon ? <img src={w.icon} alt="" className="size-5 rounded" /> : <Wallet className="size-5" aria-hidden />}
                {w.name}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {offerPassword && embeddedOn && (
        <Button variant="secondary" className="w-full" disabled={busy !== null} onClick={() => createEmbedded("password")}>
          Create a wallet with a password instead
        </Button>
      )}
    </div>
  );
}
