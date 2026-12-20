import type { ExecutionContext } from "@nestjs/common";
import type { CloudRunClient } from "@somnus/cloud-run-client";
import { ErrorCode, SomnusError } from "@somnus/errors";
import { describe, expect, it, vi } from "vitest";
import { OptionalSessionGuard } from "../../src/modules/sessions/optional-session.guard.js";
import { assertPasskeyCredentialAlive } from "../../src/modules/sessions/passkey-session-liveness.js";
import type { SessionRecord, SessionService } from "../../src/modules/sessions/session.service.js";
import { makeFakeIdentityClient } from "../support/fake-identity.js";

const ACTOR = "018f0000-0000-7000-8000-000000000abc";

function record(over: Partial<SessionRecord> = {}): SessionRecord {
  return {
    sessionId: "s1",
    firebaseUid: "uid-1",
    email: "a@example.com",
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 3_600_000),
    revokedAt: null,
    somnusUserId: ACTOR,
    client: "console",
    ...over,
  };
}

function denial(): {
  status: number;
  body: unknown;
} {
  return {
    status: 403,
    body: {
      error: {
        code: "FORBIDDEN",
        message: "Not allowed in the admin console.",
        correlationId: "c",
        details: { reasonCode: "DENIED_PASSKEY_CREDENTIAL" },
      },
    },
  };
}

describe("assertPasskeyCredentialAlive", () => {
  it("does not ask about a link session", async () => {
    const post = vi.fn();
    const revoke = vi.fn();
    await assertPasskeyCredentialAlive(
      { post } as unknown as CloudRunClient,
      { revoke } as unknown as SessionService,
      record(),
      "c",
    );
    expect(post).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });

  it("fails closed when it cannot ask, and does not revoke", async () => {
    const revoke = vi.fn();
    await expect(
      assertPasskeyCredentialAlive(
        undefined,
        { revoke } as unknown as SessionService,
        record({ passkeyCredentialId: "cred" }),
        "c",
      ),
    ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    expect(revoke).not.toHaveBeenCalled();
  });

  it("ends a passkey session that has no user id", async () => {
    const revoke = vi.fn(async () => undefined);
    await expect(
      assertPasskeyCredentialAlive(
        { post: vi.fn() } as unknown as CloudRunClient,
        { revoke } as unknown as SessionService,
        record({ passkeyCredentialId: "cred", somnusUserId: null }),
        "c",
      ),
    ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    expect(revoke).toHaveBeenCalledWith("s1");
  });

  it("leaves the session in place when identity fails for another reason", async () => {
    const revoke = vi.fn();
    const { client } = makeFakeIdentityClient(() => ({ status: 503, body: {} }));
    await expect(
      assertPasskeyCredentialAlive(
        client,
        { revoke } as unknown as SessionService,
        record({ passkeyCredentialId: "cred" }),
        "c",
      ),
    ).rejects.toBeInstanceOf(SomnusError);
    expect(revoke).not.toHaveBeenCalled();
  });

  it("leaves the session in place when the failure is not a denial", async () => {
    const revoke = vi.fn();
    const post = vi.fn(async () => {
      throw new SomnusError(ErrorCode.FORBIDDEN, "Not allowed in the admin console.", {
        correlationId: "c",
        details: {},
      });
    });
    await expect(
      assertPasskeyCredentialAlive(
        { post } as unknown as CloudRunClient,
        { revoke } as unknown as SessionService,
        record({ passkeyCredentialId: "cred" }),
        "c",
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(revoke).not.toHaveBeenCalled();
  });

  it("allows an active credential of this person", async () => {
    const revoke = vi.fn();
    const { client, requests } = makeFakeIdentityClient(() => ({
      status: 200,
      body: { roleKeys: [], capabilities: [] },
    }));
    await assertPasskeyCredentialAlive(
      client,
      { revoke } as unknown as SessionService,
      record({ passkeyCredentialId: "from-session" }),
      "c",
    );
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
      actorUserId: ACTOR,
      passkeyCredentialId: "from-session",
    });
    expect(revoke).not.toHaveBeenCalled();
  });

  it("rethrows a failure that is not an identity answer", async () => {
    const revoke = vi.fn();
    const post = vi.fn(async () => {
      throw new Error("socket");
    });
    await expect(
      assertPasskeyCredentialAlive(
        { post } as unknown as CloudRunClient,
        { revoke } as unknown as SessionService,
        record({ passkeyCredentialId: "cred" }),
        "c",
      ),
    ).rejects.toThrow("socket");
    expect(revoke).not.toHaveBeenCalled();
  });

  it("ends the session on a denial", async () => {
    const revoke = vi.fn(async () => undefined);
    const { client } = makeFakeIdentityClient(() => denial());
    await expect(
      assertPasskeyCredentialAlive(
        client,
        { revoke } as unknown as SessionService,
        record({ passkeyCredentialId: "from-session" }),
        "c",
      ),
    ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    expect(revoke).toHaveBeenCalledWith("s1");
  });
});

describe("OptionalSessionGuard and a dead passkey", () => {
  function contextFor(req: {
    cookies: Record<string, string | undefined>;
    unsignCookie: (value: string) => { valid: boolean; renew: boolean; value: string | null };
    session?: SessionRecord;
  }): ExecutionContext {
    return { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
  }

  it("ends the session and still lets the public route answer", async () => {
    const revoke = vi.fn(async () => undefined);
    const active = record({ passkeyCredentialId: "from-session" });
    const { client } = makeFakeIdentityClient(() => denial());
    const guard = new OptionalSessionGuard(
      { validate: async () => active, revoke } as unknown as SessionService,
      client,
    );
    const req = {
      cookies: { __session: "signed" },
      unsignCookie: () => ({ valid: true, renew: false, value: "s1" }),
    };
    await expect(guard.canActivate(contextFor(req))).resolves.toBe(true);
    expect(revoke).toHaveBeenCalledWith("s1");
    expect(req).not.toHaveProperty("session");
  });

  it("keeps a link session attached and does not ask identity", async () => {
    const post = vi.fn();
    const active = record();
    const guard = new OptionalSessionGuard(
      { validate: async () => active, revoke: vi.fn() } as unknown as SessionService,
      { post } as unknown as CloudRunClient,
    );
    const req: {
      cookies: Record<string, string>;
      unsignCookie: () => { valid: boolean; renew: boolean; value: string };
      session?: SessionRecord;
    } = {
      cookies: { __session: "signed" },
      unsignCookie: () => ({ valid: true, renew: false, value: "s1" }),
    };
    await expect(guard.canActivate(contextFor(req))).resolves.toBe(true);
    expect(req.session).toBe(active);
    expect(post).not.toHaveBeenCalled();
  });

  it("attaches a passkey session whose credential is still active", async () => {
    const active = record({ passkeyCredentialId: "from-session" });
    const { client } = makeFakeIdentityClient(() => ({
      status: 200,
      body: { roleKeys: [], capabilities: [] },
    }));
    const guard = new OptionalSessionGuard(
      { validate: async () => active, revoke: vi.fn() } as unknown as SessionService,
      client,
    );
    const req: {
      cookies: Record<string, string>;
      unsignCookie: () => { valid: boolean; renew: boolean; value: string };
      session?: SessionRecord;
    } = {
      cookies: { __session: "signed" },
      unsignCookie: () => ({ valid: true, renew: false, value: "s1" }),
    };
    await expect(guard.canActivate(contextFor(req))).resolves.toBe(true);
    expect(req.session).toBe(active);
  });
});
