import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  DEVICE_SECRET_HASH_HEX_LENGTH,
  deviceSecretMatches,
  hashDeviceSecret,
} from "../../src/domain/device-secret.js";
import { personScope } from "../../src/domain/person-scope.js";
import {
  decideBySequence,
  IDEMPOTENCY_KEYS_PER_DEVICE,
  keysDroppedThrough,
} from "../../src/domain/sync-decision.js";
import { isListed, readTestAccountList } from "../../src/domain/test-accounts.js";
import { WriteKindRegistry } from "../../src/domain/write-kinds.js";

const USER = "019f9452-3939-77df-baca-86ba34dfc3a0";
const OTHER = "019f9452-3939-77df-baca-8bb8440f7075";
const SECRET = `${"A".repeat(42)}_`;

describe("PersonScope", () => {
  it("is made only from a Somnus user id (UUIDv7) in canonical lowercase", () => {
    expect(personScope(USER)).toEqual({ userId: USER });
    expect(Object.isFrozen(personScope(USER))).toBe(true);
  });

  it.each([
    ["all uppercase", USER.toUpperCase()],
    ["one uppercase letter", USER.replace("baca", "bAca")],
  ])("refuses %s: never folded to lowercase", (_name, value) => {
    expect(personScope(value)).toBeNull();
  });

  it.each([undefined, "", "not-an-id", crypto.randomUUID(), 42, ["x"]])("refuses %j", (value) => {
    expect(personScope(value)).toBeNull();
  });
});

describe("device secret (stored as a hash, compared in constant time)", () => {
  it("stores SHA-256 hex, never the secret", () => {
    const hash = hashDeviceSecret(SECRET);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toHaveLength(DEVICE_SECRET_HASH_HEX_LENGTH);
    expect(hash).not.toContain(SECRET);
  });

  it("matches only the same secret", () => {
    const hash = hashDeviceSecret(SECRET);
    expect(deviceSecretMatches(SECRET, hash)).toBe(true);
    expect(deviceSecretMatches(`${"B".repeat(42)}_`, hash)).toBe(false);
  });

  it("never matches a malformed stored hash", () => {
    expect(deviceSecretMatches(SECRET, "")).toBe(false);
    expect(deviceSecretMatches(SECRET, "abcd")).toBe(false);
  });
});

describe("decideBySequence (ADR 0036 §2)", () => {
  it("replays an item at or below the high-water mark, whatever the key", () => {
    expect(decideBySequence(3, 5, false)).toEqual({ action: "replay", consumesSeq: false });
    expect(decideBySequence(5, 5, true)).toEqual({ action: "replay", consumesSeq: false });
  });

  it("refuses a gap", () => {
    expect(decideBySequence(7, 5, false)).toEqual({ action: "refuse-gap" });
    expect(decideBySequence(2, 0, true)).toEqual({ action: "refuse-gap" });
  });

  it("replays the next number when its key is known, and consumes the number", () => {
    expect(decideBySequence(6, 5, true)).toEqual({ action: "replay", consumesSeq: true });
  });

  it("applies the next number with a new key", () => {
    expect(decideBySequence(1, 0, false)).toEqual({ action: "apply" });
  });

  it("keeps the last 1,000 keys per device", () => {
    expect(IDEMPOTENCY_KEYS_PER_DEVICE).toBe(1000);
    expect(keysDroppedThrough(0)).toBe(0);
    expect(keysDroppedThrough(1000)).toBe(0);
    expect(keysDroppedThrough(1005)).toBe(5);
  });
});

describe("WriteKindRegistry", () => {
  const handler = (kind: string) => ({
    kind,
    payload: z.object({}),
    apply: async () => undefined,
  });

  it("holds one handler per kind and lists them", () => {
    const registry = new WriteKindRegistry([handler("b.second"), handler("a.first")]);
    expect(registry.kinds()).toEqual(["a.first", "b.second"]);
    expect(registry.get("a.first")?.kind).toBe("a.first");
    expect(registry.get("c.third")).toBeUndefined();
  });

  it("refuses a second handler for a kind", () => {
    expect(() => new WriteKindRegistry([handler("a.first"), handler("a.first")])).toThrow(
      "one handler",
    );
  });

  it("refuses a kind that is not a dotted lowercase token", () => {
    expect(() => new WriteKindRegistry([handler("Diary")])).toThrow("dotted");
  });

  it("an empty registry knows no kind", () => {
    expect(new WriteKindRegistry([]).kinds()).toEqual([]);
  });
});

describe("the test-account list, read by the service (ADR 0034 §8, C9)", () => {
  const scope = personScope(USER);
  const other = personScope(OTHER);
  if (scope === null || other === null) throw new Error("fixture");

  it.each([undefined, "", "off"])("%j means nobody is listed, and is not malformed", (raw) => {
    const list = readTestAccountList(raw);
    expect(list.malformed).toBe(false);
    expect(isListed(list, scope)).toBe(false);
  });

  it("lists exactly the ids given", () => {
    const list = readTestAccountList(` ${USER.toUpperCase()} `);
    expect(isListed(list, scope)).toBe(true);
    expect(isListed(list, other)).toBe(false);
  });

  it.each([
    "person@example.com",
    `${USER},person@example.com`,
    `${USER},${USER}`,
    crypto.randomUUID(),
  ])("a malformed list (%s) means nobody, and says it is malformed", (raw) => {
    const list = readTestAccountList(raw);
    expect(list.malformed).toBe(true);
    expect(isListed(list, scope)).toBe(false);
  });
});
