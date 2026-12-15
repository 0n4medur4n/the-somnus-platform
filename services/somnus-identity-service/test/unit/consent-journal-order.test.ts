import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONSENT_PURPOSE_KEYS } from "@somnus/api-contracts";
import { describe, expect, it } from "vitest";
import { CONSENT_MIGRATIONS_DIR } from "../../src/modules/consent/db/migrate.js";
import { consentPurposeKeys } from "../../src/modules/consent/db/schema/consent-purposes.schema.js";

/**
 * The order of the consent migration journal.
 *
 * Drizzle's migrator applies a journal entry only when its `when` is greater
 * than the `created_at` of the last row in `__drizzle_migrations`. Migrations
 * 0005 and 0006 are applied live, so an entry appended after them with a
 * smaller `when` would be skipped silently on the live database while every
 * fresh test database applied it. These checks fail before that can ship.
 */
type JournalEntry = { idx: number; when: number; tag: string };

const journal = JSON.parse(
  readFileSync(join(CONSENT_MIGRATIONS_DIR, "meta", "_journal.json"), "utf8"),
) as { entries: JournalEntry[] };
const entries = journal.entries;

const sqlOf = (tag: string, suffix: string) =>
  readFileSync(join(CONSENT_MIGRATIONS_DIR, `${tag}${suffix}`), "utf8");

/** Every `enum(...)` value list in a SQL file, each as an array of values. */
const enumLists = (sql: string) =>
  [...sql.matchAll(/enum\(([^)]*)\)/g)].map((match) =>
    (match[1] ?? "").split(",").map((value) => value.trim().replace(/^'|'$/g, "")),
  );

const EARLIER_SIX = CONSENT_PURPOSE_KEYS.slice(0, 6);

describe("the consent migration journal", () => {
  it("numbers its entries consecutively from 0", () => {
    expect(entries.map((entry) => entry.idx)).toEqual(entries.map((_, index) => index));
  });

  it("gives every entry a `when` strictly greater than every entry before it", () => {
    for (let index = 1; index < entries.length; index++) {
      const previous = entries[index - 1] as JournalEntry;
      const current = entries[index] as JournalEntry;
      expect(current.when, `${current.tag} after ${previous.tag}`).toBeGreaterThan(previous.when);
    }
  });

  it("has an up and a down file for every entry", () => {
    for (const { tag } of entries) {
      expect(existsSync(join(CONSENT_MIGRATIONS_DIR, `${tag}.sql`)), `${tag}.sql`).toBe(true);
      expect(existsSync(join(CONSENT_MIGRATIONS_DIR, `${tag}.down.sql`)), `${tag}.down.sql`).toBe(
        true,
      );
    }
  });

  it("ends with 0007, after the live 0006", () => {
    const [live, added] = entries.slice(-2) as [JournalEntry, JournalEntry];
    expect(live.tag).toBe("0006_legal_v5_emergency_place");
    expect(added).toMatchObject({ idx: 7, tag: "0007_wellness_data_processing_purpose" });
    expect(added.when).toBeGreaterThan(live.when);
  });
});

describe("migration 0007 and the purpose keys", () => {
  it("keeps the identity Drizzle enum identical to the contract's keys, in order", () => {
    expect([...consentPurposeKeys]).toEqual([...CONSENT_PURPOSE_KEYS]);
  });

  it("widens every enum to the contract's keys, the new value appended last", () => {
    const lists = enumLists(sqlOf("0007_wellness_data_processing_purpose", ".sql"));
    expect(lists).toHaveLength(4);
    for (const list of lists) {
      expect(list).toEqual([...CONSENT_PURPOSE_KEYS]);
      expect(list.at(-1)).toBe("wellness_data_processing");
    }
  });

  it("restores every enum to the six earlier keys on the down", () => {
    const lists = enumLists(sqlOf("0007_wellness_data_processing_purpose", ".down.sql"));
    expect(lists).toHaveLength(4);
    for (const list of lists) {
      expect(list).toEqual([...EARLIER_SIX]);
    }
  });

  it("matches the enum 0006 left, so stored values keep their index", () => {
    // 0000 also declares the locale enum; only the purpose-key enums count.
    const lists = enumLists(sqlOf("0000_initial_consent_schema", ".sql")).filter((list) =>
      list.includes("terms_acceptance"),
    );
    expect(lists).toHaveLength(4);
    for (const list of lists) {
      expect(list).toEqual([...EARLIER_SIX]);
    }
  });
});
