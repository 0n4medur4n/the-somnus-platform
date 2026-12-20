import type { ExecutionContext } from "@nestjs/common";
import { SomnusError } from "@somnus/errors";
import { describe, expect, it, vi } from "vitest";
import { SessionGuard } from "../../src/modules/sessions/session.guard.js";
import type { SessionRecord, SessionService } from "../../src/modules/sessions/session.service.js";
import { makeFakeIdentityClient } from "../support/fake-identity.js";

type FakeRequest = {
  cookies: Record<string, string | undefined>;
  correlationId?: string;
  body?: unknown;
  unsignCookie: (value: string) => { valid: boolean; renew: boolean; value: string | null };
  session?: SessionRecord;
};

function contextFor(req: FakeRequest): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

function guardWith(validate: SessionService["validate"]): SessionGuard {
  return new SessionGuard({ validate } as unknown as SessionService);
}

const NEVER_VALIDATE: SessionService["validate"] = async () => {
  throw new Error("validate() should not be called on an early rejection");
};

describe("SessionGuard", () => {
  it("throws UNAUTHENTICATED when there is no session cookie", async () => {
    const guard = guardWith(NEVER_VALIDATE);
    const req: FakeRequest = {
      cookies: {},
      unsignCookie: () => ({ valid: false, renew: false, value: null }),
    };
    await expect(guard.canActivate(contextFor(req))).rejects.toSatisfy(
      (e: unknown) => e instanceof SomnusError && e.code === "UNAUTHENTICATED",
    );
  });

  it("throws UNAUTHENTICATED when the cookie signature is invalid (tampered)", async () => {
    const guard = guardWith(NEVER_VALIDATE);
    const req: FakeRequest = {
      cookies: { __session: "tampered.value" },
      unsignCookie: () => ({ valid: false, renew: false, value: null }),
    };
    await expect(guard.canActivate(contextFor(req))).rejects.toSatisfy(
      (e: unknown) => e instanceof SomnusError && e.code === "UNAUTHENTICATED",
    );
  });

  it("throws UNAUTHENTICATED when the session is not found/valid in the store", async () => {
    const guard = guardWith(async () => null);
    const req: FakeRequest = {
      cookies: { __session: "signed.value" },
      unsignCookie: () => ({ valid: true, renew: false, value: "session-id" }),
    };
    await expect(guard.canActivate(contextFor(req))).rejects.toSatisfy(
      (e: unknown) => e instanceof SomnusError && e.code === "UNAUTHENTICATED",
    );
  });

  it("allows and attaches the session when the cookie is valid and the session is active", async () => {
    const record: SessionRecord = {
      sessionId: "session-id",
      firebaseUid: "uid-1",
      email: "u@example.com",
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 3600_000),
      revokedAt: null,
    };
    const guard = guardWith(async () => record);
    const req: FakeRequest = {
      cookies: { __session: "signed.value" },
      unsignCookie: () => ({ valid: true, renew: false, value: "session-id" }),
    };
    const allowed = await guard.canActivate(contextFor(req));
    expect(allowed).toBe(true);
    expect(req.session).toEqual(record);
  });

  it("ends the session when its passkey is dead and never reads ids from the request", async () => {
    const revoke = vi.fn(async () => undefined);
    const record: SessionRecord = {
      sessionId: "session-id",
      firebaseUid: "uid-1",
      email: "u@example.com",
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 3600_000),
      revokedAt: null,
      somnusUserId: "018f0000-0000-7000-8000-000000000abc",
      client: "console",
      passkeyCredentialId: "from-session",
    };
    const { client, requests } = makeFakeIdentityClient(() => ({
      status: 403,
      body: {
        error: {
          code: "FORBIDDEN",
          message: "Not allowed in the admin console.",
          correlationId: "c",
          details: { reasonCode: "DENIED_PASSKEY_CREDENTIAL" },
        },
      },
    }));
    const guard = new SessionGuard(
      { validate: async () => record, revoke } as unknown as SessionService,
      client,
    );
    const req: FakeRequest = {
      cookies: { __session: "signed.value" },
      body: {
        actorUserId: "018f0000-0000-7000-8000-000000000999",
        passkeyCredentialId: "from-browser",
      },
      unsignCookie: () => ({ valid: true, renew: false, value: "session-id" }),
    };
    await expect(guard.canActivate(contextFor(req))).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
    });
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
      actorUserId: "018f0000-0000-7000-8000-000000000abc",
      passkeyCredentialId: "from-session",
    });
    expect(revoke).toHaveBeenCalledWith("session-id");
    expect(req.session).toBeUndefined();
  });
});
