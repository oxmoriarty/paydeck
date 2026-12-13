import { z } from "zod";

const b64u = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+$/);

export const assertionSchema = z
  .object({
    challengeId: z.string().uuid(),
    credentialId: b64u(512),
    clientDataJSON: b64u(2048),
    authenticatorData: b64u(1024),
    signature: b64u(1024),
  })
  .strict();

export const registrationSchema = z
  .object({
    challengeId: z.string().uuid(),
    credentialId: b64u(512),
    publicKey: b64u(1024),
    algorithm: z.number().int(),
    clientDataJSON: b64u(2048),
  })
  .strict();

export const challengeRequestSchema = z
  .object({
    purpose: z.enum(["register", "enable", "send", "disable"]),
    /** Payment (pay_...) or refund (ref_...) reference. Required for a send, ignored otherwise. */
    reference: z.string().max(60).optional(),
  })
  .strict();
