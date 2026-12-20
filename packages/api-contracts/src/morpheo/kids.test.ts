import { describe, expect, it } from "vitest";
import { KidsAnswerRequestSchema, KidsCreateRequestSchema, KidsDiaryEntrySchema } from "./kids.js";

describe("Kids v0.6 transport", () => {
  const answer = { key: "episode", revision: 3 };
  it("accepts a child sex answer or an explicit absence alongside older create requests", () => {
    const entry = { ageMonths: 84, consentGiven: true, guardianConfirmed: true, locale: "es" };
    for (const childSex of [undefined, "mujer", "hombre", "unknown", "declined"]) {
      expect(KidsCreateRequestSchema.safeParse({ ...entry, childSex }).success).toBe(true);
    }
    expect(KidsCreateRequestSchema.safeParse({ ...entry, childSex: "not_observed" }).success).toBe(
      false,
    );
  });
  it("accepts who answers on the start screen, only as an authorised adult", () => {
    const entry = { ageMonths: 84, consentGiven: true, guardianConfirmed: true, locale: "es" };
    for (const respondent of [undefined, null, "mother", "father", "guardian", "other"]) {
      expect(KidsCreateRequestSchema.safeParse({ ...entry, respondent }).success).toBe(true);
    }
    for (const respondent of ["child", "declined", ""]) {
      expect(KidsCreateRequestSchema.safeParse({ ...entry, respondent }).success).toBe(false);
    }
  });
  it("accepts a known field alongside an explicit unobserved one", () => {
    expect(
      KidsAnswerRequestSchema.safeParse({
        ...answer,
        value: {
          description: { status: "known", value: "Se incorporó en la cama" },
          duration: { status: "not_observed", value: null },
        },
      }).success,
    ).toBe(true);
    expect(
      KidsAnswerRequestSchema.safeParse({ ...answer, value: true, absence: "unknown" }).success,
    ).toBe(false);
  });

  it("rejects identifiers in fields, corrections and separate details", () => {
    const address = "familia@example.com";
    expect(
      KidsAnswerRequestSchema.safeParse({
        ...answer,
        value: { description: { status: "known", value: address } },
      }).success,
    ).toBe(false);
    expect(
      KidsAnswerRequestSchema.safeParse({
        ...answer,
        value: ["other"],
        detail: address,
      }).success,
    ).toBe(false);
    expect(
      KidsAnswerRequestSchema.safeParse({
        ...answer,
        decisions: [{ id: "description", decision: "corregido", value: address }],
      }).success,
    ).toBe(false);
  });

  it("preserves observed zero separately from missing diary intervals", () => {
    const entry = {
      localDate: "2026-12-17",
      timezone: "Europe/Madrid",
      observer: "mother",
      dayType: "school",
      bed: null,
      attempt: null,
      onset: "2026-12-16T21:40:00+01:00",
      finalWake: "2026-12-17T07:15:00+01:00",
      rise: null,
      wakeIntervals: null,
      napIntervals: [],
      notes: { mood: "Tranquilo" },
    };
    expect(KidsDiaryEntrySchema.parse(entry)).toEqual(entry);
    expect(
      KidsDiaryEntrySchema.safeParse({
        ...entry,
        notes: { mood: "familia@example.com" },
      }).success,
    ).toBe(false);
    expect(
      KidsDiaryEntrySchema.safeParse({
        ...entry,
        onset: "2026-12-16T21:40:00",
      }).success,
    ).toBe(false);
  });
});
