import { z } from "zod";

/**
 * An id a device makes and the service stores as a key (device id, idempotency
 * key): a UUIDv4 (ADR 0036 conflict 8) in its canonical lowercase form only.
 * Uppercase is refused, never folded: the database compares these ids byte for
 * byte (binary collation), so one id has exactly one spelling everywhere.
 */
export const MiSuenoUuidSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, {
    message: "must be a lowercase UUIDv4",
  });

/** At most this many outbox items travel in one sync call. */
export const MI_SUENO_SYNC_MAX_ITEMS = 50;

/**
 * The random device secret of ADR 0035 §6: 32 bytes, base64url without padding.
 * The service keeps only a hash of it.
 */
export const MiSuenoDeviceSecretSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/, {
  message: "must be 32 bytes in base64url",
});

/**
 * The kind of a queued write, as a dotted token (`area.action`).
 *
 * B2 defines no kind that carries data (owner decision C6): the closed list of
 * kinds, each with its own payload schema, arrives with the phase that needs
 * it (diary in B3, the in-therapy flag in B4). Until then the service answers
 * every item `refused` with `UNKNOWN_KIND`. The kind travels only in the body,
 * never in a URL, query string or header (ADR 0036 §2).
 */
export const MiSuenoSyncKindSchema = z
  .string()
  .max(64)
  .regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/, { message: "must be a dotted kind token" });

/** One outbox item (ADR 0036 §2). */
export const MiSuenoSyncItemSchema = z
  .object({
    idempotencyKey: MiSuenoUuidSchema,
    deviceId: MiSuenoUuidSchema,
    deviceSeq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    kind: MiSuenoSyncKindSchema,
    payload: z.record(z.string(), z.unknown()),
    basedOnFlagVersion: z.number().int().min(0).optional(),
  })
  .strict();
export type MiSuenoSyncItem = z.infer<typeof MiSuenoSyncItemSchema>;

/**
 * POST /v1/mi-sueno/sync -- the single Mi Sueño write route (ADR 0036 §2). One
 * device per call; its items are sent in the order the device wrote them.
 */
export const MiSuenoSyncRequestSchema = z
  .object({
    deviceId: MiSuenoUuidSchema,
    deviceSecret: MiSuenoDeviceSecretSchema,
    items: z.array(MiSuenoSyncItemSchema).min(1).max(MI_SUENO_SYNC_MAX_ITEMS),
  })
  .strict()
  .superRefine((request, ctx) => {
    const keys = new Set<string>();
    let previousSeq = 0;
    request.items.forEach((item, index) => {
      if (item.deviceId !== request.deviceId) {
        ctx.addIssue({
          code: "custom",
          path: ["items", index, "deviceId"],
          message: "must equal the request deviceId",
        });
      }
      if (keys.has(item.idempotencyKey)) {
        ctx.addIssue({
          code: "custom",
          path: ["items", index, "idempotencyKey"],
          message: "duplicate idempotency key",
        });
      }
      keys.add(item.idempotencyKey);
      if (item.deviceSeq <= previousSeq) {
        ctx.addIssue({
          code: "custom",
          path: ["items", index, "deviceSeq"],
          message: "must increase in device order",
        });
      }
      previousSeq = item.deviceSeq;
    });
  });
export type MiSuenoSyncRequest = z.infer<typeof MiSuenoSyncRequestSchema>;

/** Each item gets one final answer (ADR 0036 §2). */
export const MI_SUENO_SYNC_OUTCOMES = ["applied", "replayed", "refused"] as const;
export const MiSuenoSyncOutcomeSchema = z.enum(MI_SUENO_SYNC_OUTCOMES);
export type MiSuenoSyncOutcome = z.infer<typeof MiSuenoSyncOutcomeSchema>;

/**
 * Stable reasons for `refused`. `SEQUENCE_GAP`: an earlier item of the same
 * device has not arrived (ADR 0036 §5, P3). `UNKNOWN_KIND`: no such kind (all
 * kinds in B2). `INVALID_PAYLOAD`: the payload fails its kind's schema (P9).
 */
export const MI_SUENO_REFUSAL_CODES = ["SEQUENCE_GAP", "UNKNOWN_KIND", "INVALID_PAYLOAD"] as const;
export const MiSuenoRefusalCodeSchema = z.enum(MI_SUENO_REFUSAL_CODES);
export type MiSuenoRefusalCode = z.infer<typeof MiSuenoRefusalCodeSchema>;

const AppliedResultSchema = z
  .object({ idempotencyKey: MiSuenoUuidSchema, outcome: z.literal("applied") })
  .strict();
const ReplayedResultSchema = z
  .object({ idempotencyKey: MiSuenoUuidSchema, outcome: z.literal("replayed") })
  .strict();
const RefusedResultSchema = z
  .object({
    idempotencyKey: MiSuenoUuidSchema,
    outcome: z.literal("refused"),
    code: MiSuenoRefusalCodeSchema,
  })
  .strict();

/** The answer for one item: a `code` only, and always, when refused. */
export const MiSuenoSyncItemResultSchema = z.discriminatedUnion("outcome", [
  AppliedResultSchema,
  ReplayedResultSchema,
  RefusedResultSchema,
]);
export type MiSuenoSyncItemResult = z.infer<typeof MiSuenoSyncItemResultSchema>;

/**
 * The answer to a sync call: one result per item, in item order, and the
 * highest `deviceSeq` the service has processed for this device.
 */
export const MiSuenoSyncResponseSchema = z
  .object({
    results: z.array(MiSuenoSyncItemResultSchema).min(1).max(MI_SUENO_SYNC_MAX_ITEMS),
    deviceHighWater: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  })
  .strict();
export type MiSuenoSyncResponse = z.infer<typeof MiSuenoSyncResponseSchema>;
