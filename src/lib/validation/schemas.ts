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
  purpose: z.enum(["signup", "login", "wallet-link"]),
});

export const verifyRequestSchema = z.object({
  walletAddress: walletAddressSchema,
  challengeId: z.string().uuid(),
  nonce: z.string().min(16).max(128),
  signature: z.string().min(80).max(100),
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
