import { z } from "zod";
import { findIdentifyingData } from "./identifying-data.js";

/**
 * Morpheo Kids, the paediatric funnel (protocol v0.4). The engine decides every
 * step. The app shows it and answers it. A model may only propose readings of
 * free text, which count after the caregiver keeps them, and may rephrase the
 * approved lines. It never sets urgency.
 *
 * `clinicalStatus` stays `pending_pediatric_review` while the protocol file
 * says it is not enabled for production claims. The result is orientation for
 * the guardian, not a diagnosis.
 */

export const KIDS_LOCALES = ["es", "en", "ca", "fr"] as const;
export const KidsLocaleSchema = z.enum(KIDS_LOCALES);

export const KidsOptionSchema = z.object({ id: z.string(), label: z.string() }).strict();
export type KidsOption = z.infer<typeof KidsOptionSchema>;

export const KidsExtractionItemSchema = z
  .object({
    id: z.string(),
    question: z.string(),
    answer: z.string(),
    evidence: z.string(),
  })
  .strict();

export const KidsExtractionSchema = z
  .object({
    source: z.string(),
    items: z.array(KidsExtractionItemSchema),
  })
  .strict();
export type KidsExtraction = z.infer<typeof KidsExtractionSchema>;

export const KidsStepSchema = z
  .object({
    key: z.string(),
    questionId: z.string(),
    kind: z.enum(["ask", "info", "confirm_extraction", "revise"]),
    type: z.enum(["bool", "int", "number", "min", "clock", "text", "enum", "info"]),
    text: z.string(),
    options: z.array(KidsOptionSchema),
    minimum: z.number().int().nullable(),
    maximum: z.number().int().nullable(),
    unit: z.string().nullable(),
    allowAbsence: z.boolean(),
    extraction: KidsExtractionSchema.nullable(),
  })
  .strict();
export type KidsStep = z.infer<typeof KidsStepSchema>;

export const KidsClosureSchema = z
  .object({ id: z.string(), kind: z.string(), text: z.string() })
  .strict();

export const KidsResultSchema = z
  .object({
    version: z.string(),
    contentSha256: z.string(),
    instrument: z.enum(["BISQ", "BEARS", "adult"]).nullable(),
    priority: z.enum(["U0", "U1", "U2", "U3", "U4"]).nullable(),
    completeness: z.enum(["complete", "UX"]),
    screen: z.boolean().nullable(),
    routes: z.array(z.string()),
    messages: z.array(z.string()),
    narrative: z.string().nullable(),
    closure: z.array(KidsClosureSchema),
    diaryStatus: z.string(),
    confirmed: z.boolean(),
    handoff: z.literal("adult").nullable(),
    blocked: z.string().nullable(),
    clinicalStatus: z.literal("pending_pediatric_review"),
    limits: z.string(),
    criterionF: z.literal("pending"),
    etiology: z.literal("undetermined"),
  })
  .strict();
export type KidsResult = z.infer<typeof KidsResultSchema>;

export const KidsStateSchema = z
  .object({
    sessionId: z.string().min(1),
    status: z.enum(["open", "finished", "stopped", "blocked"]),
    revision: z.number().int().nonnegative(),
    population: z.literal("kids"),
    instrument: z.enum(["BISQ", "BEARS", "adult"]).nullable(),
    stage: z.string().nullable(),
    step: KidsStepSchema.nullable(),
    result: KidsResultSchema.nullable(),
    urgentHelp: z.string(),
  })
  .strict();
export type KidsState = z.infer<typeof KidsStateSchema>;

export const KidsCreateRequestSchema = z
  .object({
    consentGiven: z.literal(true),
    ageMonths: z.number().int().min(0).max(1800),
    guardianConfirmed: z.literal(true),
    locale: KidsLocaleSchema,
  })
  .strict();
export type KidsCreateRequest = z.infer<typeof KidsCreateRequestSchema>;

const KidsValueSchema = z.union([z.boolean(), z.number(), z.string().min(1).max(2000)]);

export const KidsDecisionSchema = z
  .object({
    id: z.string().min(1).max(64),
    decision: z.enum(["confirmado", "corregido", "quitado"]),
    value: KidsValueSchema.nullable(),
  })
  .strict();
export type KidsDecision = z.infer<typeof KidsDecisionSchema>;

export const KidsAnswerRequestSchema = z
  .object({
    key: z.string().min(1).max(64),
    revision: z.number().int().nonnegative(),
    value: KidsValueSchema.nullable().optional(),
    absence: z.enum(["unknown", "not_observed", "declined"]).nullable().optional(),
    decisions: z.array(KidsDecisionSchema).max(40).nullable().optional(),
  })
  .strict()
  .refine(
    (body) =>
      [body.value != null, body.absence != null, body.decisions != null].filter(Boolean).length ===
      1,
    { message: "exactly one of value, absence and decisions" },
  )
  .refine(
    (body) => typeof body.value !== "string" || findIdentifyingData(body.value).length === 0,
    { message: "identifying_data" },
  );
export type KidsAnswerRequest = z.infer<typeof KidsAnswerRequestSchema>;

export const KidsRewindRequestSchema = z
  .object({
    key: z.string().min(1).max(64),
    revision: z.number().int().nonnegative(),
  })
  .strict();
export type KidsRewindRequest = z.infer<typeof KidsRewindRequestSchema>;

export const KIDS_CONTRACT_SCHEMAS = {
  KidsState: KidsStateSchema,
  KidsCreateRequest: KidsCreateRequestSchema,
  KidsAnswerRequest: KidsAnswerRequestSchema,
  KidsRewindRequest: KidsRewindRequestSchema,
} as const;
