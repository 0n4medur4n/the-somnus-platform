import { z } from "zod";
import { FUNNEL_SEXES } from "./funnel.js";
import { findIdentifyingData } from "./identifying-data.js";

/**
 * Morpheo Kids, the versioned paediatric funnel. The engine decides every
 * step. The app shows it and answers it. A model may only propose readings of
 * free text, which count after the caregiver keeps them, and may rephrase the
 * approved lines. It never sets urgency.
 *
 * `clinicalStatus` reflects the approval state of the protocol pinned to
 * the session. The result is an orientation for the guardian.
 */

export const KIDS_LOCALES = ["es", "en", "ca", "fr"] as const;
export const KidsLocaleSchema = z.enum(KIDS_LOCALES);
export const KIDS_RESPONDENTS = ["mother", "father", "guardian", "other"] as const;

export const KidsOptionSchema = z
  .object({ id: z.string(), label: z.string(), exclusive: z.boolean().optional() })
  .strict();
export type KidsOption = z.infer<typeof KidsOptionSchema>;

const KidsAbsenceSchema = z.enum(["unknown", "not_observed", "declined"]);
const KidsAbsenceOptionSchema = z.object({ id: KidsAbsenceSchema, label: z.string() }).strict();
const KidsFieldSchema = z
  .object({
    id: z.string(),
    label: z.string(),
    component: z.enum(["time", "textarea", "quantity_unit"]),
    required: z.boolean(),
    absences: z.array(KidsAbsenceOptionSchema),
    maxLength: z.number().int().nullable(),
    minimum: z.number().int().nullable(),
    units: z.array(KidsOptionSchema),
  })
  .strict();
const KidsUiSchema = z
  .object({
    component: z.enum([
      "single_select",
      "multi_select",
      "textarea",
      "duration",
      "time",
      "age_years_months",
      "integer",
      "number",
      "field_group",
    ]),
    absences: z.array(KidsAbsenceOptionSchema),
    maxLength: z.number().int().nullable(),
    maxSelected: z.number().int().nullable(),
    otherDetailMaxLength: z.number().int().nullable(),
    step: z.number().positive().nullable(),
    fields: z.array(KidsFieldSchema),
  })
  .strict();

export const KidsExtractionItemSchema = z
  .object({
    id: z.string(),
    question: z.string(),
    answer: z.string(),
    evidence: z.string(),
    input: z
      .object({
        type: z.enum(["bool", "enum", "int", "min", "number"]),
        options: z.array(KidsOptionSchema),
        minimum: z.number().int().nullable(),
        maximum: z.number().int().nullable(),
        step: z.number().positive().nullable(),
      })
      .strict()
      .nullable()
      .optional(),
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
    type: z.enum([
      "bool",
      "int",
      "number",
      "min",
      "clock",
      "text",
      "enum",
      "multi_select",
      "object",
      "info",
    ]),
    text: z.string(),
    options: z.array(KidsOptionSchema),
    minimum: z.number().int().nullable(),
    maximum: z.number().int().nullable(),
    unit: z.string().nullable(),
    allowAbsence: z.boolean(),
    extraction: KidsExtractionSchema.nullable(),
    ui: KidsUiSchema.nullable().optional(),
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
    clinicalStatus: z.enum(["pending_pediatric_review", "approved"]),
    limits: z.string(),
    criterionF: z.literal("pending"),
    etiology: z.literal("undetermined"),
    assessment: z
      .object({
        criteria: z.record(z.string(), z.union([z.boolean(), z.literal("NA")]).nullable()),
        pattern: z.union([z.boolean(), z.literal("NA")]).nullable(),
        missing: z.array(z.string()),
        reasons: z.array(z.object({ rule: z.string(), questionId: z.string() }).strict()),
        actions: z
          .object({
            matchedIds: z.array(z.string()),
            immediateIds: z.array(z.string()),
            shownIds: z.array(z.string()),
            selectedIds: z.array(z.string()),
            pendingIds: z.array(z.string()),
            followUpAt: z.string().nullable(),
          })
          .strict(),
      })
      .strict()
      .nullable()
      .optional(),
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
    notices: z.array(z.string()).optional(),
  })
  .strict();
export type KidsState = z.infer<typeof KidsStateSchema>;

export const KidsCreateRequestSchema = z
  .object({
    consentGiven: z.literal(true),
    ageMonths: z.number().int().min(0).max(1800),
    childSex: z.enum([...FUNNEL_SEXES, "unknown", "declined"]).nullish(),
    // Who answers for the child, chosen on the start screen; every option is an
    // adult authorised to answer, so the interview does not ask it again.
    respondent: z.enum(KIDS_RESPONDENTS).nullish(),
    guardianConfirmed: z.literal(true),
    locale: KidsLocaleSchema,
  })
  .strict();
export type KidsCreateRequest = z.infer<typeof KidsCreateRequestSchema>;

const KidsFieldValueSchema = z
  .object({
    status: z.union([z.literal("known"), KidsAbsenceSchema]),
    value: z
      .union([
        z.string().min(1).max(1500),
        z.object({ quantity: z.number().int().nonnegative(), unit: z.string().max(20) }).strict(),
      ])
      .nullable(),
  })
  .strict();
export const KidsValueSchema = z.union([
  z.boolean(),
  z.number(),
  z.string().min(1).max(2000),
  z.array(z.string().min(1).max(64)).min(1).max(20),
  z.record(z.string().max(64), KidsFieldValueSchema),
]);

function containsIdentifyingData(value: unknown): boolean {
  if (typeof value === "string") return findIdentifyingData(value).length > 0;
  return (
    value !== null &&
    typeof value === "object" &&
    Object.values(value).some(containsIdentifyingData)
  );
}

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
    absence: KidsAbsenceSchema.nullable().optional(),
    decisions: z.array(KidsDecisionSchema).max(40).nullable().optional(),
    detail: z.string().min(1).max(300).nullable().optional(),
  })
  .strict()
  .refine(
    (body) =>
      [body.value != null, body.absence != null, body.decisions != null].filter(Boolean).length ===
      1,
    { message: "exactly one of value, absence and decisions" },
  )
  .refine(
    (body) =>
      !containsIdentifyingData(body.value) &&
      !containsIdentifyingData(body.detail) &&
      !body.decisions?.some((item) => containsIdentifyingData(item.value)),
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

const KidsDiaryIntervalSchema = z
  .object({
    start: z.iso.datetime({ offset: true }),
    end: z.iso.datetime({ offset: true }),
  })
  .strict();
const KidsDiaryNoteSchema = z.enum([
  "feeds",
  "help",
  "breathing",
  "events",
  "illness",
  "medication",
  "mood",
  "sleepiness",
]);
const KidsDiaryInstantSchema = z.iso.datetime({ offset: true }).nullable();
export const KidsDiaryEntrySchema = z
  .object({
    localDate: z.iso.date(),
    timezone: z.string().min(1).max(64),
    observer: z.enum(["mother", "father", "guardian", "other"]),
    dayType: z.enum(["school", "free", "atypical"]),
    bed: KidsDiaryInstantSchema,
    attempt: KidsDiaryInstantSchema,
    onset: KidsDiaryInstantSchema,
    finalWake: KidsDiaryInstantSchema,
    rise: KidsDiaryInstantSchema,
    wakeIntervals: z.array(KidsDiaryIntervalSchema).max(20).nullable(),
    napIntervals: z.array(KidsDiaryIntervalSchema).max(20).nullable(),
    notes: z.partialRecord(KidsDiaryNoteSchema, z.string().trim().min(1).max(500)),
  })
  .strict()
  .refine((entry) => !containsIdentifyingData(entry.notes), {
    message: "identifying_data",
  });
export type KidsDiaryEntry = z.infer<typeof KidsDiaryEntrySchema>;

const KidsDiaryMetricSchema = z
  .object({
    observedDays: z.number().int().nonnegative(),
    recordedDays: z.number().int().nonnegative(),
    meanMinutes: z.number().nullable(),
    medianMinutes: z.number().nullable(),
    minimumMinutes: z.number().nullable(),
    maximumMinutes: z.number().nullable(),
    schoolMeanMinutes: z.number().nullable(),
    freeMeanMinutes: z.number().nullable(),
  })
  .strict();
export const KidsDiaryStateSchema = z
  .object({
    entries: z.array(KidsDiaryEntrySchema),
    review: z
      .object({
        status: z.enum(["incomplete", "provisional", "complete"]),
        validDays: z.number().int().nonnegative(),
        targetDays: z.number().int().positive(),
        night: KidsDiaryMetricSchema,
        naps: KidsDiaryMetricSchema,
        total: KidsDiaryMetricSchema,
      })
      .strict(),
  })
  .strict();
export type KidsDiaryState = z.infer<typeof KidsDiaryStateSchema>;

export const KIDS_CONTRACT_SCHEMAS = {
  KidsState: KidsStateSchema,
  KidsCreateRequest: KidsCreateRequestSchema,
  KidsAnswerRequest: KidsAnswerRequestSchema,
  KidsRewindRequest: KidsRewindRequestSchema,
  KidsDiaryEntry: KidsDiaryEntrySchema,
  KidsDiaryState: KidsDiaryStateSchema,
} as const;
