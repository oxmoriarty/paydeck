import { errors, json } from "@/lib/api/respond";
import { logError } from "@/lib/log";
import { adminClient } from "@/lib/supabase/admin";
import { replaceRequestSchema } from "@/lib/validation/schemas";
import { embeddedWalletsConfig, walletKindAvailable, walletKindFor } from "@/server/embedded";
import { recordAudit } from "@/server/services/audit";
import { replaceWalletTwoSignature } from "@/server/services/wallet-change";
import { walletChangeDeps } from "@/server/wallet-change";
import { guardWalletChange } from "@/server/wallet-change/guard";

const FAILED = { error: "verification_failed", message: "Wallet verification failed. Request new messages and try again." };

/**
 * Normal wallet replacement. Needs a sign in within 15 minutes, a signature from the CURRENT wallet and a
 * separate signature from the NEW wallet. The current address is read from the database.
 */
export async function POST(request: Request) {
  const g = await guardWalletChange(request, { fresh: true });
  if (g instanceof Response) return g;
  const parsed = replaceRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errors.badRequest();
  const body = parsed.data;
  const { data: current } = await adminClient().from("wallets").select("address").eq("user_id", g.user.id).maybeSingle();
  if (!current) return errors.forbidden();
  // Embedded wallets: switching to or from one records the new kind in the same transaction as the swap. The new wallet
  // proves control with the same signed message as any wallet. Embedded needs the feature on and the migration applied.
  const currentKind = await walletKindFor(g.user.id);
  const wantKind = body.newWalletKind ?? "external";
  if (wantKind === "embedded" && (!embeddedWalletsConfig().enabled || !(await walletKindAvailable()))) {
    return json({ error: "not_found", message: "Not available." }, 404);
  }
  try {
    const r = await replaceWalletTwoSignature(walletChangeDeps(), {
      userId: g.user.id,
      currentAddress: current.address as string,
      newAddress: body.newWalletAddress,
      oldProof: body.old,
      newProof: body.new,
      walletName: body.walletName ?? null,
      ipHash: g.ipHash,
      ...(wantKind === "embedded" || currentKind === "embedded" ? { newKind: wantKind } : {}),
    });
    if (r.ok) return json({ ok: true });
    await recordAudit({ type: "wallet_replace_failed", actorUserId: g.user.id, ipHash: g.ipHash, metadata: { reason: r.reason } });
    if (r.reason === "wallet_unavailable" || r.reason === "same_wallet") {
      return json({ error: "wallet_unavailable", message: "This wallet cannot be linked to your account." }, 409);
    }
    return json(FAILED, 400);
  } catch {
    logError("wallet_replace_failed");
    return errors.server();
  }
}
