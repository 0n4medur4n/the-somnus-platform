import { describe, expect, it } from "vitest";
import {
  ConsentMigrationRefusal,
  pendingTags,
  readConsentTarget,
  targetLine,
} from "../../scripts/consent-migration.js";

const JOURNAL = [
  { tag: "0004_legal_v3_profile_and_marketing", when: 1792175320380 },
  { tag: "0005_legal_v4_case_records", when: 1793707200000 },
  { tag: "0006_legal_v5_emergency_place", when: 1796558400000 },
] as const;

const baseEnv = {
  CONSENT_DATABASE_URL: "mysql://reader:s3cret-value@db.example:4000/somnus_consent",
  CONSENT_DB_SSL: "true",
};

describe("readConsentTarget", () => {
  it("names the host, port and database, and keeps the address out of that line", () => {
    const target = readConsentTarget(baseEnv);
    expect(target.database).toBe("somnus_consent");
    expect(target.ssl).toBe(true);
    const line = targetLine(target);
    expect(line).toBe("target host=db.example port=4000 database=somnus_consent ssl=true");
    expect(line).not.toContain("s3cret-value");
    expect(line).not.toContain("reader");
  });

  it("prints port=default when the address omits one", () => {
    const target = readConsentTarget({
      CONSENT_DATABASE_URL: "mysql://reader:s3cret-value@db.example/somnus_consent",
      CONSENT_DB_SSL: "false",
    });
    expect(targetLine(target)).toBe(
      "target host=db.example port=default database=somnus_consent ssl=false",
    );
    expect(target.ssl).toBe(false);
  });

  it("refuses while DATABASE_URL is set, including an empty value", () => {
    expect(() => readConsentTarget({ ...baseEnv, DATABASE_URL: "" })).toThrow(
      ConsentMigrationRefusal,
    );
    expect(() =>
      readConsentTarget({ ...baseEnv, DATABASE_URL: "mysql://u:p@h/somnus_identity" }),
    ).toThrow(/only opens somnus_consent/);
  });

  it("refuses a database that is not somnus_consent, without repeating the address", () => {
    expect(() =>
      readConsentTarget({
        ...baseEnv,
        CONSENT_DATABASE_URL: "mysql://reader:s3cret-value@db.example:4000/somnus_identity",
      }),
    ).toThrow(/^The database name is not somnus_consent\.$/);
  });

  it("refuses a missing or unreadable address without echoing it", () => {
    expect(() => readConsentTarget({ CONSENT_DB_SSL: "false" })).toThrow(
      /CONSENT_DATABASE_URL is not set/,
    );
    expect(() =>
      readConsentTarget({ CONSENT_DATABASE_URL: "not a url", CONSENT_DB_SSL: "false" }),
    ).toThrow(/^CONSENT_DATABASE_URL could not be parsed\.$/);
    expect(() => readConsentTarget({ ...baseEnv, CONSENT_DB_SSL: "yes" })).toThrow(
      /CONSENT_DB_SSL must be true or false/,
    );
  });
});

describe("pendingTags", () => {
  it("lists 0005 and 0006 when the cursor is the 0004 timestamp", () => {
    expect(pendingTags(JOURNAL, 1792175320380)).toEqual([
      "0005_legal_v4_case_records",
      "0006_legal_v5_emergency_place",
    ]);
  });

  it("lists nothing when the cursor is the 0006 timestamp", () => {
    expect(pendingTags(JOURNAL, 1796558400000)).toEqual([]);
  });

  it("treats an equal cursor as already applied, and a missing table as everything", () => {
    expect(pendingTags(JOURNAL, 1793707200000)).toEqual(["0006_legal_v5_emergency_place"]);
    expect(pendingTags(JOURNAL, null)).toEqual(JOURNAL.map((entry) => entry.tag));
  });
});
