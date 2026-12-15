import type { CloudRunClient } from "@somnus/cloud-run-client";
import { ErrorCode, SomnusError } from "@somnus/errors";
import { describe, expect, it, vi } from "vitest";
import type { EventPublisher } from "../../src/infrastructure/events/event-publisher.js";
import { PasskeyRegistrationService } from "../../src/modules/passkeys/passkey.service.js";
import {
  credentialWithoutAccount,
  firstPasskeySessionAllowed,
  PASSKEY_FAILURE,
  PASSKEY_USER_LIMIT,
} from "../../src/modules/passkeys/passkey-policy.js";
import type { ActorResolver } from "../../src/modules/sessions/actor-resolver.service.js";
import type { SessionRecord } from "../../src/modules/sessions/session.service.js";

const now = new Date("2026-12-14T12:00:00.000Z");

function session(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    sessionId: "s",
    firebaseUid: "firebase",
    email: "person@example.com",
    emailVerified: true,
    createdAt: now,
    expiresAt: new Date(now.getTime() + 60_000),
    revokedAt: null,
    somnusUserId: "019f9452-3937-721d-b19e-1721427dc157",
    client: "console",
    amr: ["email_link"],
    authTime: new Date(now.getTime() - 60_000),
    ...overrides,
  };
}

function service(
  posts: Array<{ path: string; body: unknown; headers?: Record<string, string> }>,
  publish = vi.fn(async () => undefined),
) {
  const identity = {
    post: async (path: string, request: { body?: unknown; headers?: Record<string, string> }) => {
      posts.push({ path, body: request.body, headers: request.headers });
      if (path.endsWith("/admin-context")) {
        return { body: { roleKeys: ["platform_admin"], capabilities: [] } };
      }
      if (path.endsWith("/registration/options"))
        return { body: { ok: true, options: { challenge: "c" } } };
      return { body: { ok: true } };
    },
  } as unknown as CloudRunClient;
  const actors = {
    resolve: async (record: SessionRecord) => record.somnusUserId ?? "resolved",
  } as unknown as ActorResolver;
  return new PasskeyRegistrationService(identity, { publish } as EventPublisher, actors);
}

describe("first passkey session", () => {
  it("allows a console email-link sign-in under 10 minutes", () => {
    expect(firstPasskeySessionAllowed(session(), now)).toBe(true);
  });

  it("refuses an app session, another amr, and a sign-in that is 10 minutes old", () => {
    expect(firstPasskeySessionAllowed(session({ client: "app" }), now)).toBe(false);
    expect(firstPasskeySessionAllowed(session({ amr: ["password"] }), now)).toBe(false);
    expect(
      firstPasskeySessionAllowed(
        session({ authTime: new Date(now.getTime() - 10 * 60 * 1000) }),
        now,
      ),
    ).toBe(false);
  });

  it("drops a user id supplied in the body", () => {
    expect(credentialWithoutAccount({ userId: "other", kind: "additional", id: "cred" })).toEqual({
      id: "cred",
    });
  });
});

describe("passkey registration service", () => {
  it("calls identity with the session user and not the body's user", async () => {
    const posts: Array<{ path: string; body: unknown; headers?: Record<string, string> }> = [];
    const result = await service(posts).options(session(), "127.0.0.1", "corr", now);
    expect(result).toEqual({ challenge: "c" });
    const call = posts.find((post) => post.path.endsWith("/registration/options"));
    expect(call?.headers?.["x-somnus-actor-id"]).toBe(session().somnusUserId);
    expect(call?.body).toEqual({});
    expect(JSON.stringify(call?.body)).not.toContain("other");
  });

  it("answers the same generic error for a bad session and for an identity refusal", async () => {
    const posts: Array<{ path: string; body: unknown }> = [];
    const bad = service(posts).verify(
      session({ client: "app" }),
      { userId: "other" },
      "127.0.0.1",
      "c",
      now,
    );
    await expect(bad).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      message: PASSKEY_FAILURE,
    });
    expect(posts.some((post) => post.path.includes("passkeys"))).toBe(false);

    const refused: typeof posts = [];
    const identity = {
      post: async (path: string) => {
        refused.push({ path, body: {} });
        if (path.endsWith("/admin-context"))
          return { body: { roleKeys: ["platform_admin"], capabilities: [] } };
        return { body: { ok: false } };
      },
    } as unknown as CloudRunClient;
    const actors = { resolve: async () => session().somnusUserId } as unknown as ActorResolver;
    const failing = new PasskeyRegistrationService(
      identity,
      { publish: async () => undefined },
      actors,
    );
    await expect(failing.options(session(), "10.0.0.1", "c", now)).rejects.toMatchObject({
      message: PASSKEY_FAILURE,
    });
  });

  it("stops after the per-user limit without another ceremony", async () => {
    const posts: Array<{ path: string }> = [];
    const registration = service(posts);
    const current = session();
    for (let i = 0; i < PASSKEY_USER_LIMIT; i++) {
      await registration.options(current, `10.0.0.${i}`, "c", now);
    }
    const before = posts.filter((post) => post.path.endsWith("/registration/options")).length;
    await expect(registration.options(current, "10.1.0.1", "c", now)).rejects.toBeInstanceOf(
      SomnusError,
    );
    expect(posts.filter((post) => post.path.endsWith("/registration/options"))).toHaveLength(
      before,
    );
  });

  it("does not wait out a stuck audit", async () => {
    vi.useFakeTimers();
    const posts: Array<{ path: string }> = [];
    const registration = service(posts, () => new Promise(() => undefined));
    const pending = registration.options(session({ client: "app" }), "127.0.0.1", "c", now);
    const failed = expect(pending).rejects.toBeInstanceOf(SomnusError);
    await vi.advanceTimersByTimeAsync(2_000);
    await failed;
    vi.useRealTimers();
  });
});
