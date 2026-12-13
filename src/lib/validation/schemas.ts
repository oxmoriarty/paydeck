import { z } from "zod";
import { checkUsername } from "./username";

export const usernameSchema = z.string().max(40).refine((v) => checkUsername(v).ok, {
  message: "Use 3 to 20 letters, numbers or underscores.",
});

export const walletAddressSchema = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, "Invalid wallet address");

export const usernameLoginSchema = z.object({
  username: z.string().min(1).max(40),
  password: z.string().min(1).max(256),
});

export const challengeRequestSchema = z.object({
  walletAddress: walletAddressSchema,
  purpose: z.enum(["signup", "login", "wallet-replace-old", "wallet-replace-new", "wallet-recovery"]),
});

const signedMessageSchema = z.string().max(1500).regex(/^[A-Za-z0-9+/]+={0,2}$/).optional();

export const verifyRequestSchema = z.object({
  walletAddress: walletAddressSchema,
  challengeId: z.string().uuid(),
  nonce: z.string().min(16).max(128),
  signature: z.string().min(80).max(100),
  /** What the wallet reports it signed (base64). Sent so an off-chain header wrapped message can be verified. */
  signedMessage: signedMessageSchema,
  walletName: z.string().max(60).optional(),
});

export const profileRequestSchema = z.discriminatedUnion("accountType", [
  z.object({ accountType: z.literal("personal"), username: usernameSchema, displayName: z.string().trim().max(60).optional() }),
  z.object({
    accountType: z.literal("merchant"),
    username: usernameSchema,
    displayName: z.string().trim().max(60).optional(),
    businessName: z.string().trim().min(1).max(120),
  }),
]);

const proofSchema = z.object({
  challengeId: z.string().uuid(),
  nonce: z.string().min(16).max(128),
  signature: z.string().min(80).max(100),
  signedMessage: signedMessageSchema,
});

export const replaceRequestSchema = z.object({
  newWalletAddress: walletAddressSchema,
  old: proofSchema,
  new: proofSchema,
  walletName: z.string().max(60).optional(),
  /** Embedded wallets only. Absent means an external wallet. */
  newWalletKind: z.enum(["external", "embedded"]).optional(),
});

export const embeddedLinkSchema = z.object({
  walletAddress: walletAddressSchema,
  challengeId: z.string().uuid(),
  nonce: z.string().min(16).max(128),
  signature: z.string().min(64).max(128),
});

export const recoveryRequestSchema = z.object({ newWalletAddress: walletAddressSchema, proof: proofSchema });
export const recoveryIdSchema = z.object({ requestId: z.string().uuid() });
export const emailCodeSchema = z.object({ code: z.string().regex(/^\d{6,8}$/) });

export const recoveryDecisionSchema = z
  .object({
    decision: z.enum(["approved", "rejected"]),
    explanation: z.string().trim().min(10).max(2000),
    evidenceRefs: z.array(z.string().trim().min(3).max(300)).min(1).max(10),
  })
  .strict();
