import { z } from "zod";
import { UUIDv4Schema } from "../uuid.js";
import { MiSuenoDeviceSecretSchema } from "./sync.js";

/**
 * GET /v1/mi-sueno/config. Answered only for an account on the test list
 * (anyone else gets 404, ADR 0034 §8), so the body says only that Mi Sueño is
 * on. The app registers its service worker only after this answer (owner
 * decision C2).
 */
export const MiSuenoConfigResponseSchema = z.object({ enabled: z.literal(true) }).strict();
export type MiSuenoConfigResponse = z.infer<typeof MiSuenoConfigResponseSchema>;

/**
 * GET /v1/mi-sueno/state?deviceId=…: the asking device, as a query parameter
 * (a GET has no body). The answer is read in the asking person's scope only.
 */
export const MiSuenoStateQuerySchema = z.object({ deviceId: UUIDv4Schema }).strict();
export type MiSuenoStateQuery = z.infer<typeof MiSuenoStateQuerySchema>;

/**
 * GET /v1/mi-sueno/state. In B2 it carries only the highest `deviceSeq` the
 * service has processed for the asking device; each later phase adds the
 * person's own data.
 */
export const MiSuenoStateResponseSchema = z
  .object({
    deviceHighWater: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  })
  .strict();
export type MiSuenoStateResponse = z.infer<typeof MiSuenoStateResponseSchema>;

/**
 * POST /v1/mi-sueno/device-status. Asked anonymously by a device whose session
 * ended with a 401, to learn whether it still exists (ADR 0035 §6). A device
 * told `unknown` wipes its Mi Sueño data. The answer reveals nothing else.
 */
export const MiSuenoDeviceStatusRequestSchema = z
  .object({
    deviceId: UUIDv4Schema,
    deviceSecret: MiSuenoDeviceSecretSchema,
  })
  .strict();
export type MiSuenoDeviceStatusRequest = z.infer<typeof MiSuenoDeviceStatusRequestSchema>;

export const MI_SUENO_DEVICE_STATUSES = ["known", "unknown"] as const;
export const MiSuenoDeviceStatusResponseSchema = z
  .object({ status: z.enum(MI_SUENO_DEVICE_STATUSES) })
  .strict();
export type MiSuenoDeviceStatusResponse = z.infer<typeof MiSuenoDeviceStatusResponseSchema>;

/**
 * Edge -> wellness service, during account deletion (ADR 0035 §6): every Mi
 * Sueño row of the person is erased in one transaction. A second call is a
 * no-op and answers the same. Nothing is kept, so there is nothing to report.
 */
export const MiSuenoEraseResponseSchema = z.object({ erased: z.literal(true) }).strict();
export type MiSuenoEraseResponse = z.infer<typeof MiSuenoEraseResponseSchema>;
