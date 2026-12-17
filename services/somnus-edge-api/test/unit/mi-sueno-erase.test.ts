import { ErrorCode, SomnusError } from "@somnus/errors";
import { createLogger, type Logger } from "@somnus/observability";
import { describe, expect, it } from "vitest";
import { ACTOR_ID_HEADER } from "../../src/infrastructure/internal-clients/headers.js";
import { InMemoryProfilePhotoStore } from "../../src/infrastructure/storage/profile-photo-store.js";
import { MeService } from "../../src/modules/me/me.service.js";
import type { MiSuenoSettings } from "../../src/modules/mi-sueno/mi-sueno.settings.js";
import {
  MiSuenoAccountErasure,
  NON_CANONICAL_ERASE_LOG,
} from "../../src/modules/mi-sueno/mi-sueno-account-erasure.js";
import type { ActorResolver } from "../../src/modules/sessions/actor-resolver.service.js";
import type { SessionRecord, SessionService } from "../../src/modules/sessions/session.service.js";
import {
  makeFakeIdentityClient,
  type RecordedRequest,
  type ScriptedResponse,
} from "../support/fake-identity.js";

/**
 * ADR 0035 §6 and test 10, owner decision C12: account deletion erases Mi
 * Sueño data only for listed test accounts, after every other erasure and
 * before the identity account; a wellness failure stops before identity. For
 * every other account the deletion is exactly what it was before this step
 * existed: same calls, same order, same requests.
 */

const LISTED = "019b2c4e-0000-7000-8000-00000000000a";
const NOT_LISTED = "019b2c4e-0000-7000-8000-00000000000c";
const UPPER = "019B2C4E-0000-7000-8000-0000000000AD";

const FAST_RETRY = {
  maxAttempts: 3,
  initialDelayMs: 1,
  maxDelayMs: 5,
  backoffMultiplier: 2,
  jitter: false,
};

const ON = (listed: string[]): MiSuenoSettings => ({
  enabled: true,
  baseUrl: "https://wellness.example.test",
  audience: "https://wellness.example.test",
  listed: new Set(listed),
});
const OFF: MiSuenoSettings = { enabled: false };

function captureLogger(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  const logger = createLogger({
    service: { name: "somnus-edge-api", env: "test", version: "0", commit: "test" },
    correlationId: "test",
    level: "debug",
    write: (line) => lines.push(line),
  });
  return { logger, lines };
}

type Run = {
  order: string[];
  requests: Record<string, RecordedRequest[]>;
  lines: string[];
  outcome: Promise<void>;
};

/**
 * Runs one account deletion. `step` is what is wired in: "none" is the edge
 * before this PR (no erasure step at all); otherwise a Mi Sueño step with the
 * given settings, whose wellness client answers with `wellness`.
 */
function runDeletion(
  actorId: string,
  step:
    | "none"
    | {
        settings: MiSuenoSettings;
        wellness?: (req: RecordedRequest) => ScriptedResponse | Promise<ScriptedResponse>;
        nullClient?: boolean;
      },
): Run {
  const order: string[] = [];
  const record =
    (name: string, answer: (req: RecordedRequest) => ScriptedResponse) =>
    (req: RecordedRequest) => {
      order.push(`${name} ${req.method} ${req.path}`);
      return answer(req);
    };
  const morpheo = makeFakeIdentityClient(
    record("morpheo", (req) =>
      req.method === "GET"
        ? {
            status: 200,
            body: {
              assessments: [
                {
                  sessionId: "sess-1",
                  role: "adult",
                  level: "L3",
                  stop: false,
                  createdAt: "2026-10-19T10:00:00+00:00",
                },
              ],
            },
          }
        : { status: 200, body: { deleted: 1 } },
    ),
  );
  const report = makeFakeIdentityClient(
    record("report", () => ({ status: 200, body: { deleted: 1 } })),
  );
  const worker = makeFakeIdentityClient(
    record("worker", () => ({ status: 200, body: { erased: true, removedShares: 0 } })),
  );
  const identity = makeFakeIdentityClient(record("identity", () => ({ status: 204 })));
  const sessions = {
    eraseSignInIdentity: async () => {
      order.push("sessions eraseSignInIdentity");
    },
  } as unknown as SessionService;
  const photos = new (class extends InMemoryProfilePhotoStore {
    override async remove(id: string): Promise<void> {
      order.push("photos remove");
      await super.remove(id);
    }
  })();
  const resolver = { resolve: async () => actorId } as unknown as ActorResolver;
  const session = {
    sessionId: "s1",
    firebaseUid: "f1",
    email: "person@example.com",
    somnusUserId: actorId,
  } as unknown as SessionRecord;
  const { logger, lines } = captureLogger();

  const wellness =
    step === "none"
      ? null
      : makeFakeIdentityClient(
          (req) => {
            order.push(`wellness ${req.method} ${req.path}`);
            return (step.wellness ?? (() => ({ status: 200, body: { erased: true } })))(req);
          },
          { retry: FAST_RETRY },
        );
  const args = [
    identity.client,
    morpheo.client,
    resolver,
    sessions,
    photos,
    worker.client,
    report.client,
  ] as const;
  const service =
    step === "none"
      ? new MeService(...args)
      : new MeService(
          ...args,
          new MiSuenoAccountErasure(
            step.settings,
            step.nullClient ? null : (wellness?.client ?? null),
            300,
            logger,
          ),
        );

  return {
    order,
    requests: {
      morpheo: morpheo.requests,
      report: report.requests,
      worker: worker.requests,
      identity: identity.requests,
      wellness: wellness?.requests ?? [],
    },
    lines,
    outcome: service.deleteAccount(session, "corr-1"),
  };
}

const TODAY = [
  "morpheo GET /internal/v1/assessments/mine",
  "report POST /internal/v1/reports/person/delete",
  "morpheo POST /internal/v1/maintenance/user-assessments/delete",
  "worker POST /internal/v1/drive/account/erase",
  "worker POST /internal/v1/notifications/recipient/erase",
  "photos remove",
  "identity DELETE /v1/me",
  "sessions eraseSignInIdentity",
];

describe("account deletion of an account that is not a listed Mi Sueño account: exactly as before", () => {
  it("the edge before this step deletes in this order (the baseline)", async () => {
    const before = runDeletion(NOT_LISTED, "none");
    await expect(before.outcome).resolves.toBeUndefined();
    expect(before.order).toEqual(TODAY);
  });

  it.each([
    ["Mi Sueño off", { settings: OFF, nullClient: true }],
    ["Mi Sueño on, account not listed", { settings: ON([LISTED]) }],
    [
      "Mi Sueño on, only other accounts listed, wellness would fail",
      { settings: ON([LISTED]), wellness: () => ({ status: 500 }) },
    ],
  ])("%s: same calls, same order, same requests, no wellness call", async (_name, step) => {
    const before = runDeletion(NOT_LISTED, "none");
    const now = runDeletion(NOT_LISTED, step);
    await expect(before.outcome).resolves.toBeUndefined();
    await expect(now.outcome).resolves.toBeUndefined();
    expect(now.order).toEqual(before.order);
    expect(now.requests).toEqual({ ...before.requests, wellness: [] });
    expect(now.lines).toEqual([]);
  });

  it("a session id that is not a lowercase UUIDv7 is never folded to match the list: no call, one error line without values, deletion as before", async () => {
    const before = runDeletion(UPPER, "none");
    const now = runDeletion(UPPER, { settings: ON([UPPER.toLowerCase()]) });
    await expect(before.outcome).resolves.toBeUndefined();
    await expect(now.outcome).resolves.toBeUndefined();
    expect(now.order).toEqual(before.order);
    expect(now.requests["wellness"]).toEqual([]);
    expect(now.lines).toHaveLength(1);
    const line = JSON.parse(now.lines[0] ?? "{}") as Record<string, unknown>;
    expect(line["level"]).toBe("error");
    expect(line["message"]).toBe(NON_CANONICAL_ERASE_LOG);
    expect(line["data"]).toBeUndefined();
    expect(now.lines[0]?.toLowerCase()).not.toContain(UPPER.toLowerCase());
  });
});

describe("account deletion of a listed Mi Sueño account (ADR 0035 §6, test 10)", () => {
  it("erases Mi Sueño after every other erasure and before the identity account, as the session's person", async () => {
    const run = runDeletion(LISTED, { settings: ON([LISTED]) });
    await expect(run.outcome).resolves.toBeUndefined();
    expect(run.order).toEqual([
      ...TODAY.slice(0, 6),
      "wellness POST /internal/v1/mi-sueno/erase",
      ...TODAY.slice(6),
    ]);
    const sent = run.requests["wellness"]?.[0];
    expect(sent?.headers[ACTOR_ID_HEADER]).toBe(LISTED);
    expect(sent?.body).toBeUndefined();
  });

  it("checks no consent: the erase runs whatever the consent state, and no consent call is made", async () => {
    const run = runDeletion(LISTED, { settings: ON([LISTED]) });
    await run.outcome;
    const everyPath = Object.values(run.requests).flatMap((reqs) => reqs.map((r) => r.path));
    expect(everyPath).not.toContain("/internal/v1/consents/check");
    expect(run.requests["wellness"]).toHaveLength(1);
  });

  it.each([
    [
      "401 (the edge's fault)",
      () => ({
        status: 401,
        body: {
          error: { code: "UNAUTHENTICATED", message: "wellness-detail", correlationId: "w" },
        },
      }),
    ],
    [
      "400",
      () => ({
        status: 400,
        body: {
          error: { code: "VALIDATION_FAILED", message: "wellness-detail", correlationId: "w" },
        },
      }),
    ],
    [
      "404",
      () => ({
        status: 404,
        body: { error: { code: "NOT_FOUND", message: "wellness-detail", correlationId: "w" } },
      }),
    ],
    [
      "500",
      () => ({
        status: 500,
        body: { error: { code: "INTERNAL", message: "wellness-detail", correlationId: "w" } },
      }),
    ],
    ["503", () => ({ status: 503 })],
    ["an answer outside the contract", () => ({ status: 200, body: { erased: false } })],
    [
      "a network failure",
      () => {
        throw new TypeError("fetch failed: wellness-detail");
      },
    ],
  ] as Array<[string, () => ScriptedResponse]>)(
    "wellness %s: 502 UPSTREAM_UNAVAILABLE without wellness details, and nothing after it runs",
    async (_name, answer) => {
      const run = runDeletion(LISTED, { settings: ON([LISTED]), wellness: answer });
      const error = await run.outcome.then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(SomnusError);
      expect((error as SomnusError).code).toBe(ErrorCode.UPSTREAM_UNAVAILABLE);
      expect((error as SomnusError).details).toEqual({});
      expect((error as SomnusError).message).not.toContain("wellness-detail");
      expect(run.order).not.toContain("identity DELETE /v1/me");
      expect(run.order).not.toContain("sessions eraseSignInIdentity");
      expect(run.order.at(-1)).toBe("wellness POST /internal/v1/mi-sueno/erase");
    },
  );

  it("keeps the client's usual retries: a 503 then a success erases once and the deletion completes", async () => {
    let calls = 0;
    const run = runDeletion(LISTED, {
      settings: ON([LISTED]),
      wellness: () => {
        calls += 1;
        return calls === 1 ? { status: 503 } : { status: 200, body: { erased: true } };
      },
    });
    await expect(run.outcome).resolves.toBeUndefined();
    expect(run.requests["wellness"]).toHaveLength(2);
    expect(run.order).toContain("identity DELETE /v1/me");
  });

  it("logs one line of the Mi Sueño shape, with no person in it", async () => {
    const ok = runDeletion(LISTED, { settings: ON([LISTED]) });
    await ok.outcome;
    const failed = runDeletion(LISTED, {
      settings: ON([LISTED]),
      wellness: () => ({ status: 500 }),
    });
    await failed.outcome.catch(() => undefined);
    for (const [run, status] of [
      [ok, 200],
      [failed, 502],
    ] as const) {
      expect(run.lines).toHaveLength(1);
      const line = JSON.parse(run.lines[0] ?? "{}") as Record<string, unknown>;
      expect(line["message"]).toBe("mi-sueno request");
      expect(line["correlationId"]).toBe("corr-1");
      expect(Object.keys(line["data"] as object).sort()).toEqual(["latencyMs", "route", "status"]);
      expect((line["data"] as { route: string; status: number }).route).toBe("mi-sueno.erase");
      expect((line["data"] as { status: number }).status).toBe(status);
      expect(run.lines[0]).not.toContain(LISTED);
      expect(run.lines[0]).not.toContain("person@example.com");
    }
  });
});
