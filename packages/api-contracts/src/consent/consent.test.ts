import { describe, expect, it } from "vitest";
import { UUIDv7 } from "../uuid.js";
import { ConsentCheckRequestSchema, ConsentCheckResponseSchema } from "./consent-check.js";
import {
  ACCOUNT_CONSENT_PURPOSE_KEYS,
  CONSENT_PURPOSE_KEYS,
  ConsentPurposeKeySchema,
  REQUIRED_CONSENT_PURPOSE_KEYS,
} from "./consent-purpose.js";
import {
  ConsentCreateRequestSchema,
  ConsentReceiptSchema,
  ConsentRecordsResponseSchema,
  ConsentStatusListResponseSchema,
  ConsentStatusSchema,
  ConsentWithdrawRequestSchema,
} from "./consent-receipt.js";
import {
  CurrentLegalDocumentsResponseSchema,
  LegalDocumentVersionSchema,
} from "./legal-document.js";

describe("ConsentPurposeKeySchema", () => {
  it("accepts every documented purpose key", () => {
    for (const key of CONSENT_PURPOSE_KEYS) {
      expect(ConsentPurposeKeySchema.safeParse(key).success).toBe(true);
    }
  });

  it("rejects an unknown purpose key", () => {
    expect(ConsentPurposeKeySchema.safeParse("newsletter").success).toBe(false);
  });
});

describe("wellness_data_processing (Mi Sueño, ADR 0035 §2)", () => {
  const BEFORE_MI_SUENO = [
    "terms_acceptance",
    "privacy_policy_acknowledgement",
    "health_data_processing",
    "professional_sharing",
    "marketing",
    "research_participation",
  ];

  it("is appended last; the six earlier keys keep their order (the database ENUM order)", () => {
    expect(CONSENT_PURPOSE_KEYS).toEqual([...BEFORE_MI_SUENO, "wellness_data_processing"]);
  });

  it("is its own purpose, separate from health_data_processing", () => {
    expect(ConsentPurposeKeySchema.parse("wellness_data_processing")).toBe(
      "wellness_data_processing",
    );
    expect(ConsentPurposeKeySchema.parse("health_data_processing")).toBe("health_data_processing");
    expect(new Set(CONSENT_PURPOSE_KEYS).size).toBe(CONSENT_PURPOSE_KEYS.length);
  });

  it("is not required, and the required purposes are exactly the three they were", () => {
    expect(REQUIRED_CONSENT_PURPOSE_KEYS.has("wellness_data_processing")).toBe(false);
    expect([...REQUIRED_CONSENT_PURPOSE_KEYS].sort()).toEqual([
      "health_data_processing",
      "privacy_policy_acknowledgement",
      "terms_acceptance",
    ]);
  });

  it("is not listed on the account consent screens, which list exactly the six earlier purposes", () => {
    expect(ACCOUNT_CONSENT_PURPOSE_KEYS).toEqual(BEFORE_MI_SUENO);
  });

  it("can be asked about through the consent check", () => {
    expect(
      ConsentCheckRequestSchema.safeParse({
        userId: UUIDv7(),
        purposeKey: "wellness_data_processing",
      }).success,
    ).toBe(true);
  });
});

const DOCUMENT = {
  id: UUIDv7(),
  purposeKey: "privacy_policy_acknowledgement",
  title: "Privacy Policy",
  version: 1,
  locale: "es",
  content: "...",
  contentSha256: "a".repeat(64),
  effectiveAt: new Date().toISOString(),
};

describe("LegalDocumentVersionSchema", () => {
  it("accepts a valid version", () => {
    expect(LegalDocumentVersionSchema.safeParse(DOCUMENT).success).toBe(true);
  });

  it("requires a lowercase hex SHA-256 fingerprint of the text", () => {
    for (const contentSha256 of ["", "A".repeat(64), "a".repeat(63), "z".repeat(64)]) {
      expect(LegalDocumentVersionSchema.safeParse({ ...DOCUMENT, contentSha256 }).success).toBe(
        false,
      );
    }
    const { contentSha256: _omitted, ...withoutHash } = DOCUMENT;
    expect(LegalDocumentVersionSchema.safeParse(withoutHash).success).toBe(false);
  });
});

describe("ConsentRecordsResponseSchema", () => {
  it("carries each consent with the exact document version it was given against", () => {
    const record = {
      receiptId: UUIDv7(),
      purposeKey: "health_data_processing",
      source: "morpheo-assessment",
      consentedAt: new Date().toISOString(),
      document: { ...DOCUMENT, purposeKey: "health_data_processing" },
    };
    expect(ConsentRecordsResponseSchema.safeParse({ receipts: [record] }).success).toBe(true);
    expect(
      ConsentRecordsResponseSchema.safeParse({
        receipts: [{ ...record, withdrawnAt: new Date().toISOString() }],
      }).success,
    ).toBe(true);
    const { document: _document, ...withoutDocument } = record;
    expect(ConsentRecordsResponseSchema.safeParse({ receipts: [withoutDocument] }).success).toBe(
      false,
    );
  });
});

describe("CurrentLegalDocumentsResponseSchema", () => {
  it("accepts an empty document list", () => {
    expect(CurrentLegalDocumentsResponseSchema.safeParse({ documents: [] }).success).toBe(true);
  });
});

describe("ConsentCreateRequestSchema", () => {
  it("accepts a minimal request and defaults source", () => {
    const r = ConsentCreateRequestSchema.safeParse({ purposeKey: "marketing" });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.source).toBe("app");
  });

  it("rejects unknown keys", () => {
    expect(
      ConsentCreateRequestSchema.safeParse({ purposeKey: "marketing", token: "x" }).success,
    ).toBe(false);
  });
});

describe("ConsentWithdrawRequestSchema", () => {
  it("accepts an empty body (reason is optional)", () => {
    expect(ConsentWithdrawRequestSchema.safeParse({}).success).toBe(true);
  });
});

describe("ConsentReceiptSchema", () => {
  it("accepts a receipt with no organization/withdrawal", () => {
    const r = ConsentReceiptSchema.safeParse({
      id: UUIDv7(),
      userId: UUIDv7(),
      purposeKey: "health_data_processing",
      legalDocumentVersionId: UUIDv7(),
      source: "app",
      consentedAt: new Date().toISOString(),
    });
    expect(r.success).toBe(true);
  });
});

describe("ConsentStatusSchema / ConsentStatusListResponseSchema", () => {
  it("every purpose round-trips through the status list response", () => {
    const purposes = CONSENT_PURPOSE_KEYS.map((purposeKey) =>
      ConsentStatusSchema.parse({
        purposeKey,
        consented: false,
        current: false,
        withdrawn: false,
      }),
    );
    expect(ConsentStatusListResponseSchema.safeParse({ purposes }).success).toBe(true);
  });
});

describe("ConsentCheckRequestSchema / ConsentCheckResponseSchema", () => {
  it("accepts a valid check request and response", () => {
    expect(
      ConsentCheckRequestSchema.safeParse({
        userId: UUIDv7(),
        purposeKey: "health_data_processing",
      }).success,
    ).toBe(true);
    expect(
      ConsentCheckResponseSchema.safeParse({ consented: true, withdrawn: false }).success,
    ).toBe(true);
  });

  it("rejects an unknown purposeKey", () => {
    expect(
      ConsentCheckRequestSchema.safeParse({ userId: UUIDv7(), purposeKey: "nope" }).success,
    ).toBe(false);
  });
});
