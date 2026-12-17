import { UUIDv7 } from "@somnus/api-contracts";
import type { CloudRunClient } from "@somnus/cloud-run-client";
import { ErrorCode } from "@somnus/errors";
import { describe, expect, it, vi } from "vitest";
import { PRODUCTION_CONSOLE_ORIGIN } from "../../src/config/edge-config.js";
import type { EventPublisher } from "../../src/infrastructure/events/event-publisher.js";
import { PasskeyRegistrationService } from "../../src/modules/passkeys/passkey.service.js";
import { PasskeyAuthenticationService } from "../../src/modules/passkeys/passkey-authentication.service.js";
import {
  assertionWithoutAccount,
  optionsWithoutAllowCredentials,
  PASSKEY_FAILURE,
  PASSKEY_IP_LIMIT,
  passkeySignInOriginAllowed,
} from "../../src/modules/passkeys/passkey-policy.js";
import type { ActorResolver } from "../../src/modules/sessions/actor-resolver.service.js";
import type { SessionRecord, SessionService } from "../../src/modules/sessions/session.service.js";

const CONSOLE = PRODUCTION_CONSOLE_ORIGIN;
const USER = "018f0000-0000-7000-8000-000000000abc";
const now = new Date("2026-12-16T12:00:00.000Z");

const FORGED = [
  "https://console.thesomnus.com.example",
  "https://evil.example/console.thesomnus.com",
  "https://example.com/https://console.thesomnus.com",
  "http://console.thesomnus.com",
  "https://console.thesomnus.com:443",
  "https://console.thesomnus.com.",
  "https://Console.thesomnus.com",
  "https://console.thesomnus.com/admin",
  undefined,
  null,
  [CONSOLE],
];

function resolveBody(status: "active" | "suspended" | "deleted" = "active", userId = USER) {
  return {
    userId,
    email: "person@example.com",
    locale: "es",
    status,
  };
}

function service(options: {
  posts?: Array<{ path: string; body: unknown }>;
  auth?: unknown;
  resolve?: unknown;
  resolveThrows?: boolean;
  create?: SessionService["create"];
  setSomnusUserId?: SessionService["setSomnusUserId"];
}) {
  const posts = options.posts ?? [];
  const identity = {
    post: async (path: string, request: { body?: unknown }) => {
      posts.push({ path, body: request.body });
      if (path.endsWith("/authentication/options")) {
        return {
          body: {
            ok: true,
            options: { challenge: "challenge", allowCredentials: [{ id: "hidden-credential" }] },
          },
        };
      }
      if (path.endsWith("/users/resolve")) {
        if (options.resolveThrows) throw new Error("resolve down");
        return { body: options.resolve ?? resolveBody() };
      }
      return { body: options.auth ?? { ok: false } };
    },
  } as unknown as CloudRunClient;
  const created: unknown[] = [];
  const sessions = {
    create:
      options.create ??
      (async (input: unknown) => {
        created.push(input);
        return {
          sessionId: "session-1",
          somnusUserId: null,
          expiresAt: new Date(now.getTime() + 10 * 60 * 60 * 1000),
          firebaseUid: "firebase-1",
          email: "person@example.com",
          ...(input as object),
        } as SessionRecord;
      }),
    setSomnusUserId: options.setSomnusUserId ?? (async () => undefined),
    revoke: async () => undefined,
  } as unknown as SessionService;
  return {
    posts,
    created,
    auth: new PasskeyAuthenticationService(
      identity,
      { publish: async () => undefined } as EventPublisher,
      sessions,
    ),
  };
}

describe("passkey sign-in origin", () => {
  it("allows only an origin equal to the console origin", () => {
    expect(passkeySignInOriginAllowed(CONSOLE, CONSOLE)).toBe(true);
    for (const origin of FORGED) {
      expect(passkeySignInOriginAllowed(origin, CONSOLE), String(origin)).toBe(false);
    }
  });

  it("drops an account the browser names and a credential list", () => {
    expect(
      assertionWithoutAccount({
        id: "cred",
        email: "browser@example.com",
        userId: "other",
        firebaseUid: "other-firebase",
        response: { clientDataJSON: "c" },
      }),
    ).toEqual({ id: "cred", response: { clientDataJSON: "c" } });
    expect(
      optionsWithoutAllowCredentials({
        challenge: "c",
        allowCredentials: [{ id: "hidden" }],
      }),
    ).toEqual({ challenge: "c" });
    expect(optionsWithoutAllowCredentials({ rpId: "console.thesomnus.com" })).toBeNull();
  });
});

describe("passkey authentication service", () => {
  it("does not call identity for a non-console origin and creates no session", async () => {
    const posts: Array<{ path: string; body: unknown }> = [];
    const { auth, created } = service({ posts });
    await expect(
      auth.options("https://app.thesomnus.com", "127.0.0.1", "c", now),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      message: PASSKEY_FAILURE,
    });
    await expect(
      auth.authenticate(
        "https://app.thesomnus.com",
        { email: "a@example.com" },
        "10.0.0.2",
        "c",
        now,
      ),
    ).rejects.toMatchObject({ message: PASSKEY_FAILURE });
    expect(posts).toEqual([]);
    expect(created).toEqual([]);
  });

  it("returns options without the credential list", async () => {
    const { auth } = service({});
    const options = await auth.options(CONSOLE, "127.0.0.1", "c", now);
    expect(options).toEqual({ challenge: "challenge" });
    expect(JSON.stringify(options)).not.toContain("hidden-credential");
  });

  it("creates a console passkey session from the identity account, not the body", async () => {
    const posts: Array<{ path: string; body: unknown }> = [];
    const { auth, created } = service({
      posts,
      auth: {
        ok: true,
        userId: USER,
        firebaseUid: "firebase-from-identity",
        credentialId: "cred-from-identity",
        activated: true,
      },
    });
    const session = await auth.authenticate(
      CONSOLE,
      {
        id: "assertion",
        email: "browser@example.com",
        userId: UUIDv7(),
        firebaseUid: "browser-firebase",
      },
      "127.0.0.1",
      "c",
      now,
    );
    expect(session.somnusUserId).toBe(USER);
    expect(created).toEqual([
      expect.objectContaining({
        firebaseUid: "firebase-from-identity",
        email: "person@example.com",
        client: "console",
        amr: ["passkey"],
        authTime: now,
        stepUpAt: null,
        passkeyCredentialId: "cred-from-identity",
      }),
    ]);
    const forwarded = posts.find((post) => post.path.endsWith("/authentication"));
    expect(JSON.stringify(forwarded?.body)).not.toContain("browser@example.com");
    expect(posts.some((post) => post.path.includes("admin-context"))).toBe(false);
    expect(posts.some((post) => post.path.endsWith("/users/resolve"))).toBe(true);
  });

  it("creates no session for a suspended account, a deleted account, or a mismatched user", async () => {
    for (const status of ["suspended", "deleted"] as const) {
      const { auth, created } = service({
        auth: {
          ok: true,
          userId: USER,
          firebaseUid: "firebase-1",
          credentialId: "cred",
          activated: false,
        },
        resolve: resolveBody(status),
      });
      await expect(
        auth.authenticate(CONSOLE, { id: "assertion" }, "10.1.0.1", "c", now),
      ).rejects.toMatchObject({ message: PASSKEY_FAILURE });
      expect(created).toEqual([]);
    }
    const mismatched = service({
      auth: {
        ok: true,
        userId: USER,
        firebaseUid: "firebase-1",
        credentialId: "cred",
        activated: false,
      },
      resolve: resolveBody("active", UUIDv7()),
    });
    await expect(
      mismatched.auth.authenticate(CONSOLE, { id: "assertion" }, "10.1.0.2", "c", now),
    ).rejects.toMatchObject({ message: PASSKEY_FAILURE });
    expect(mismatched.created).toEqual([]);
  });

  it("creates no session when identity refuses the assertion", async () => {
    const { auth, created } = service({ auth: { ok: false } });
    await expect(
      auth.authenticate(CONSOLE, { id: "assertion" }, "10.2.0.1", "c", now),
    ).rejects.toMatchObject({ message: PASSKEY_FAILURE });
    expect(created).toEqual([]);
  });

  it("uses its own per-IP counter", async () => {
    const posts: Array<{ path: string }> = [];
    const registrationIdentity = {
      post: async (path: string) => {
        posts.push({ path });
        if (path.endsWith("/admin-context")) {
          return { body: { roleKeys: ["platform_admin"], capabilities: [] } };
        }
        return { body: { ok: true, options: { challenge: "c" } } };
      },
    } as unknown as CloudRunClient;
    const actors = {
      resolve: async (record: SessionRecord) => record.somnusUserId ?? USER,
    } as unknown as ActorResolver;
    const registration = new PasskeyRegistrationService(
      registrationIdentity,
      { publish: async () => undefined },
      actors,
    );
    for (let i = 0; i < PASSKEY_IP_LIMIT; i++) {
      const session = {
        sessionId: "s",
        firebaseUid: "f",
        email: "person@example.com",
        emailVerified: true,
        createdAt: now,
        expiresAt: new Date(now.getTime() + 60_000),
        revokedAt: null,
        somnusUserId: UUIDv7(),
        client: "console",
        amr: ["email_link"],
        authTime: now,
      } as SessionRecord;
      await registration.options(session, "203.0.113.9", "c", now);
    }
    const { auth, posts: signInPosts } = service({});
    await expect(auth.options(CONSOLE, "203.0.113.9", "c", now)).resolves.toEqual({
      challenge: "challenge",
    });
    expect(signInPosts.some((post) => post.path.endsWith("/authentication/options"))).toBe(true);
  });

  it("stops after its own per-IP limit without calling identity again", async () => {
    const { auth, posts } = service({});
    for (let i = 0; i < PASSKEY_IP_LIMIT; i++) {
      await auth.options(CONSOLE, "198.51.100.8", "c", now);
    }
    const before = posts.length;
    await expect(auth.options(CONSOLE, "198.51.100.8", "c", now)).rejects.toMatchObject({
      message: PASSKEY_FAILURE,
    });
    expect(posts).toHaveLength(before);
  });

  it("revokes the session when the user id cannot be stored", async () => {
    const revoke = vi.fn(async () => undefined);
    const sessions = {
      create: async () =>
        ({
          sessionId: "session-1",
          somnusUserId: null,
        }) as SessionRecord,
      setSomnusUserId: async () => {
        throw new Error("firestore");
      },
      revoke,
    } as unknown as SessionService;
    const identity = {
      post: async (path: string) => {
        if (path.endsWith("/users/resolve")) return { body: resolveBody() };
        return {
          body: {
            ok: true,
            userId: USER,
            firebaseUid: "firebase-1",
            credentialId: "cred",
            activated: true,
          },
        };
      },
    } as unknown as CloudRunClient;
    const auth = new PasskeyAuthenticationService(
      identity,
      { publish: async () => undefined },
      sessions,
    );
    await expect(
      auth.authenticate(CONSOLE, { id: "assertion" }, "10.9.0.1", "c", now),
    ).rejects.toMatchObject({ message: PASSKEY_FAILURE });
    expect(revoke).toHaveBeenCalledWith("session-1");
  });
});
