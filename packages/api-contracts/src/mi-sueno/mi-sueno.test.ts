import { describe, expect, it } from "vitest";
import { z } from "zod";
import { UUIDv7 } from "../uuid.js";
import * as miSueno from "./index.js";
import {
  MI_SUENO_CONTRACT_SCHEMAS,
  MI_SUENO_SYNC_MAX_ITEMS,
  MI_SUENO_TEST_ACCOUNTS_MAX,
  MiSuenoConfigResponseSchema,
  MiSuenoDeviceStatusRequestSchema,
  MiSuenoDeviceStatusResponseSchema,
  MiSuenoEraseResponseSchema,
  MiSuenoStateQuerySchema,
  MiSuenoStateResponseSchema,
  MiSuenoSyncItemResultSchema,
  MiSuenoSyncItemSchema,
  MiSuenoSyncRequestSchema,
  MiSuenoSyncResponseSchema,
  MiSuenoTestAccountListSchema,
  MiSuenoUuidSchema,
} from "./index.js";

const DEVICE = "9b2f1c3e-4a5d-4e6f-8a7b-1c2d3e4f5a6b";
const OTHER_DEVICE = "3d1e2f4a-5b6c-4d7e-9f80-a1b2c3d4e5f6";
const SECRET = `${"A".repeat(42)}_`;
const USER_A = "019f9452-3939-77df-baca-86ba34dfc3a0";
const USER_B = "019f9452-3939-77df-baca-8bb8440f7075";

function item(deviceSeq: number, overrides: Record<string, unknown> = {}) {
  return {
    idempotencyKey: crypto.randomUUID(),
    deviceId: DEVICE,
    deviceSeq,
    kind: "test.noop",
    payload: {},
    ...overrides,
  };
}

/** Parse, serialise to JSON, parse again: the value must survive unchanged. */
function roundTrip(schema: z.ZodType, value: unknown): unknown {
  const first = schema.parse(value);
  const second = schema.parse(JSON.parse(JSON.stringify(first)));
  expect(second).toEqual(first);
  return first;
}

describe("Mi Sueño contracts: valid fixtures round-trip", () => {
  const valid: Array<[string, z.ZodType, unknown]> = [
    ["config", MiSuenoConfigResponseSchema, { enabled: true }],
    ["state", MiSuenoStateResponseSchema, { deviceHighWater: 0 }],
    ["state query", MiSuenoStateQuerySchema, { deviceId: DEVICE }],
    [
      "device status request",
      MiSuenoDeviceStatusRequestSchema,
      { deviceId: DEVICE, deviceSecret: SECRET },
    ],
    ["device status known", MiSuenoDeviceStatusResponseSchema, { status: "known" }],
    ["device status unknown", MiSuenoDeviceStatusResponseSchema, { status: "unknown" }],
    ["erase", MiSuenoEraseResponseSchema, { erased: true }],
    ["item", MiSuenoSyncItemSchema, item(1)],
    ["item with flag version", MiSuenoSyncItemSchema, item(2, { basedOnFlagVersion: 0 })],
    [
      "request, one item",
      MiSuenoSyncRequestSchema,
      { deviceId: DEVICE, deviceSecret: SECRET, items: [item(1)] },
    ],
    [
      "request, fifty items",
      MiSuenoSyncRequestSchema,
      {
        deviceId: DEVICE,
        deviceSecret: SECRET,
        items: Array.from({ length: MI_SUENO_SYNC_MAX_ITEMS }, (_, index) => item(index + 1)),
      },
    ],
    ["result applied", MiSuenoSyncItemResultSchema, { idempotencyKey: DEVICE, outcome: "applied" }],
    [
      "result replayed",
      MiSuenoSyncItemResultSchema,
      { idempotencyKey: DEVICE, outcome: "replayed" },
    ],
    [
      "result refused",
      MiSuenoSyncItemResultSchema,
      { idempotencyKey: DEVICE, outcome: "refused", code: "UNKNOWN_KIND" },
    ],
    [
      "response",
      MiSuenoSyncResponseSchema,
      {
        results: [
          { idempotencyKey: DEVICE, outcome: "applied" },
          { idempotencyKey: OTHER_DEVICE, outcome: "refused", code: "SEQUENCE_GAP" },
        ],
        deviceHighWater: 7,
      },
    ],
  ];

  it.each(valid)("%s", (_name, schema, value) => {
    expect(roundTrip(schema, value)).toEqual(value);
  });
});

describe("Mi Sueño contracts: invalid fixtures are refused", () => {
  const invalid: Array<[string, z.ZodType, unknown]> = [
    ["config off", MiSuenoConfigResponseSchema, { enabled: false }],
    ["config extra field", MiSuenoConfigResponseSchema, { enabled: true, ids: [] }],
    ["state negative", MiSuenoStateResponseSchema, { deviceHighWater: -1 }],
    ["state query v7 device", MiSuenoStateQuerySchema, { deviceId: USER_A }],
    ["state query extra field", MiSuenoStateQuerySchema, { deviceId: DEVICE, kind: "x" }],
    ["state fraction", MiSuenoStateResponseSchema, { deviceHighWater: 1.5 }],
    ["status other value", MiSuenoDeviceStatusResponseSchema, { status: "deleted" }],
    ["status extra field", MiSuenoDeviceStatusResponseSchema, { status: "known", userId: USER_A }],
    [
      "device secret short",
      MiSuenoDeviceStatusRequestSchema,
      { deviceId: DEVICE, deviceSecret: "abc" },
    ],
    [
      "device secret padded",
      MiSuenoDeviceStatusRequestSchema,
      { deviceId: DEVICE, deviceSecret: `${"A".repeat(42)}=` },
    ],
    ["device id v7", MiSuenoDeviceStatusRequestSchema, { deviceId: USER_A, deviceSecret: SECRET }],
    ["erase false", MiSuenoEraseResponseSchema, { erased: false }],
    ["item seq zero", MiSuenoSyncItemSchema, item(0)],
    ["item seq fraction", MiSuenoSyncItemSchema, item(1.5)],
    ["item kind in capitals", MiSuenoSyncItemSchema, item(1, { kind: "Diary.Entry" })],
    ["item kind without a dot", MiSuenoSyncItemSchema, item(1, { kind: "diary" })],
    ["item kind too long", MiSuenoSyncItemSchema, item(1, { kind: `a.${"b".repeat(63)}` })],
    ["item payload not an object", MiSuenoSyncItemSchema, item(1, { payload: "text" })],
    ["item payload an array", MiSuenoSyncItemSchema, item(1, { payload: [1] })],
    ["item flag version negative", MiSuenoSyncItemSchema, item(1, { basedOnFlagVersion: -1 })],
    ["item extra field", MiSuenoSyncItemSchema, item(1, { recordedAt: "2026-12-14T08:00:00Z" })],
    [
      "request no items",
      MiSuenoSyncRequestSchema,
      { deviceId: DEVICE, deviceSecret: SECRET, items: [] },
    ],
    [
      "request fifty-one items",
      MiSuenoSyncRequestSchema,
      {
        deviceId: DEVICE,
        deviceSecret: SECRET,
        items: Array.from({ length: MI_SUENO_SYNC_MAX_ITEMS + 1 }, (_, index) => item(index + 1)),
      },
    ],
    [
      "request item of another device",
      MiSuenoSyncRequestSchema,
      { deviceId: DEVICE, deviceSecret: SECRET, items: [item(1, { deviceId: OTHER_DEVICE })] },
    ],
    [
      "request duplicate idempotency key",
      MiSuenoSyncRequestSchema,
      {
        deviceId: DEVICE,
        deviceSecret: SECRET,
        items: [
          item(1, { idempotencyKey: OTHER_DEVICE }),
          item(2, { idempotencyKey: OTHER_DEVICE }),
        ],
      },
    ],
    [
      "request out of device order",
      MiSuenoSyncRequestSchema,
      { deviceId: DEVICE, deviceSecret: SECRET, items: [item(2), item(1)] },
    ],
    [
      "request repeated sequence",
      MiSuenoSyncRequestSchema,
      { deviceId: DEVICE, deviceSecret: SECRET, items: [item(3), item(3)] },
    ],
    ["request without secret", MiSuenoSyncRequestSchema, { deviceId: DEVICE, items: [item(1)] }],
    [
      "refused without code",
      MiSuenoSyncItemResultSchema,
      { idempotencyKey: DEVICE, outcome: "refused" },
    ],
    [
      "applied with a code",
      MiSuenoSyncItemResultSchema,
      { idempotencyKey: DEVICE, outcome: "applied", code: "UNKNOWN_KIND" },
    ],
    [
      "refused with an unknown code",
      MiSuenoSyncItemResultSchema,
      { idempotencyKey: DEVICE, outcome: "refused", code: "THERAPY_PAUSE" },
    ],
    [
      "unknown outcome",
      MiSuenoSyncItemResultSchema,
      { idempotencyKey: DEVICE, outcome: "pending" },
    ],
    ["response no results", MiSuenoSyncResponseSchema, { results: [], deviceHighWater: 0 }],
  ];

  it.each(invalid)("%s", (_name, schema, value) => {
    expect(schema.safeParse(value).success).toBe(false);
  });
});

describe("Mi Sueño idempotency keys and device ids carry no time (UUIDv4 only)", () => {
  it("refuses a UUIDv7 idempotency key", () => {
    expect(MiSuenoSyncItemSchema.safeParse(item(1, { idempotencyKey: UUIDv7() })).success).toBe(
      false,
    );
  });

  it("refuses a UUIDv7 device id, in the item and in the request", () => {
    const v7 = UUIDv7();
    expect(MiSuenoSyncItemSchema.safeParse(item(1, { deviceId: v7 })).success).toBe(false);
    expect(
      MiSuenoSyncRequestSchema.safeParse({
        deviceId: v7,
        deviceSecret: SECRET,
        items: [item(1, { deviceId: v7 })],
      }).success,
    ).toBe(false);
  });

  it("refuses a UUIDv7 idempotency key in a result", () => {
    expect(
      MiSuenoSyncItemResultSchema.safeParse({ idempotencyKey: UUIDv7(), outcome: "applied" })
        .success,
    ).toBe(false);
  });
});

describe("Mi Sueño ids are canonical lowercase: uppercase is refused, not folded", () => {
  const UPPER = DEVICE.toUpperCase();

  it("the schema takes a lowercase UUIDv4 and returns it unchanged", () => {
    expect(MiSuenoUuidSchema.parse(DEVICE)).toBe(DEVICE);
  });

  it.each([
    ["all uppercase", UPPER],
    ["one uppercase letter", DEVICE.replace("b", "B")],
  ])("refuses %s", (_name, value) => {
    expect(MiSuenoUuidSchema.safeParse(value).success).toBe(false);
  });

  it("refuses an uppercase device id or key wherever the sync carries one", () => {
    const cases: Array<[z.ZodType, unknown]> = [
      [MiSuenoSyncItemSchema, item(1, { deviceId: UPPER })],
      [MiSuenoSyncItemSchema, item(1, { idempotencyKey: OTHER_DEVICE.toUpperCase() })],
      [
        MiSuenoSyncRequestSchema,
        { deviceId: UPPER, deviceSecret: SECRET, items: [item(1, { deviceId: UPPER })] },
      ],
      [MiSuenoStateQuerySchema, { deviceId: UPPER }],
      [MiSuenoDeviceStatusRequestSchema, { deviceId: UPPER, deviceSecret: SECRET }],
      [MiSuenoSyncItemResultSchema, { idempotencyKey: UPPER, outcome: "applied" }],
    ];
    for (const [schema, value] of cases) expect(schema.safeParse(value).success).toBe(false);
  });
});

describe("Mi Sueño test-account list (ADR 0034 §8 and test 11)", () => {
  it("is off for everyone when empty, blank or `off`", () => {
    for (const value of ["", "   ", "off", " off\n"]) {
      expect(MiSuenoTestAccountListSchema.parse(value)).toEqual([]);
    }
  });

  it("holds opaque UUIDv7 user ids, trimmed and in lowercase", () => {
    expect(MiSuenoTestAccountListSchema.parse(` ${USER_A} , ${USER_B.toUpperCase()}\n`)).toEqual([
      USER_A,
      USER_B,
    ]);
  });

  it("refuses an email, alone or among valid ids", () => {
    expect(MiSuenoTestAccountListSchema.safeParse("tester@example.com").success).toBe(false);
    expect(
      MiSuenoTestAccountListSchema.safeParse(`${USER_A},tester@example.com,${USER_B}`).success,
    ).toBe(false);
  });

  it("refuses any other identifier: a UUIDv4, a name, an empty entry, a duplicate", () => {
    for (const value of [
      DEVICE,
      "Tester One",
      `${USER_A},,${USER_B}`,
      `${USER_A},${USER_A}`,
      `${USER_A};${USER_B}`,
    ]) {
      expect(MiSuenoTestAccountListSchema.safeParse(value).success).toBe(false);
    }
  });

  it(`refuses more than ${MI_SUENO_TEST_ACCOUNTS_MAX} ids`, () => {
    const ids = Array.from({ length: MI_SUENO_TEST_ACCOUNTS_MAX + 1 }, () => UUIDv7());
    expect(MiSuenoTestAccountListSchema.safeParse(ids.join(",")).success).toBe(false);
    expect(MiSuenoTestAccountListSchema.parse(ids.slice(1).join(","))).toHaveLength(
      MI_SUENO_TEST_ACCOUNTS_MAX,
    );
  });

  it("never echoes the configured value in its error messages", () => {
    const result = MiSuenoTestAccountListSchema.safeParse(`${USER_A},tester@example.com`);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues.map((issue) => issue.message))).not.toContain(
      "tester@example.com",
    );
  });
});

/** Field names that would turn Mi Sueño into a score (ADR 0028 rule 6, D10, D11). */
const FORBIDDEN_FIELD = /points|score|streak|rank|leaderboard|consecutive/i;

function propertyNames(node: unknown, found: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const child of node) propertyNames(child, found);
  } else if (node !== null && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "properties" && value !== null && typeof value === "object") {
        found.push(...Object.keys(value));
      }
      propertyNames(value, found);
    }
  }
  return found;
}

describe("no Mi Sueño contract carries points, score or streak (ADR 0028 rule 6)", () => {
  it("every exported schema is in the table the scan walks", () => {
    const exported = Object.entries(miSueno)
      .filter(([name]) => name.endsWith("Schema"))
      .map(([name]) => name)
      .sort();
    expect(Object.keys(MI_SUENO_CONTRACT_SCHEMAS).sort()).toEqual(exported);
  });

  it.each(Object.entries(MI_SUENO_CONTRACT_SCHEMAS))("%s", (_name, schema) => {
    for (const io of ["input", "output"] as const) {
      const names = propertyNames(z.toJSONSchema(schema, { io, unrepresentable: "any" }));
      expect(names.filter((name) => FORBIDDEN_FIELD.test(name))).toEqual([]);
    }
  });

  it("the scan does see nested properties (a guard against a scan that finds nothing)", () => {
    const names = propertyNames(z.toJSONSchema(MiSuenoSyncResponseSchema, { io: "output" }));
    expect(names).toEqual(
      expect.arrayContaining(["results", "outcome", "code", "deviceHighWater"]),
    );
  });
});
