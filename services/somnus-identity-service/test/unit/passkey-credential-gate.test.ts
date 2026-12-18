import { describe, expect, it } from "vitest";
import { AuthorizationService } from "../../src/domain/authorization/authorization.service.js";
import { passkeyCredentialBlocks } from "../../src/domain/authorization/passkey-credential.js";

const ACTOR = "018f0000-0000-7000-8000-000000000abc";
const OTHER = "018f0000-0000-7000-8000-000000000999";

describe("passkeyCredentialBlocks", () => {
  it("allows a missing credential id and blocks every other bad fact", () => {
    expect(passkeyCredentialBlocks(ACTOR, undefined)).toBe(false);
    expect(passkeyCredentialBlocks(ACTOR, null)).toBe(true);
    expect(passkeyCredentialBlocks(ACTOR, { userId: OTHER, active: true })).toBe(true);
    expect(passkeyCredentialBlocks(ACTOR, { userId: ACTOR, active: false })).toBe(true);
    expect(passkeyCredentialBlocks(ACTOR, { userId: ACTOR, active: true })).toBe(false);
  });
});

describe("admin decisions and a passkey credential", () => {
  function service(
    row: {
      userId: string;
      activatedAt: Date | null;
      revokedAt: Date | null;
      lockedAt: Date | null;
    } | null,
  ) {
    const passkeys = {
      findByCredentialId: async () => row,
    };
    const users = { findById: async () => ({ status: "active" as const }) };
    const roleAssignments = { listActiveForUser: async () => [] };
    const roles = { findManyByIds: async () => [] };
    return new AuthorizationService(
      users as never,
      roleAssignments as never,
      roles as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      passkeys as never,
    );
  }

  const liveRow = {
    userId: ACTOR,
    activatedAt: new Date(),
    revokedAt: null,
    lockedAt: null,
  };

  it("denies a dead, unknown, or foreign credential and leaves a link session alone", async () => {
    const pending = await service({
      userId: ACTOR,
      activatedAt: null,
      revokedAt: null,
      lockedAt: null,
    }).checkAdminCapability({
      actorUserId: ACTOR as never,
      capability: "admin_break_glass",
      passkeyCredentialId: Buffer.from("pending").toString("base64url"),
    });
    expect(pending.reasonCode).toBe("DENIED_PASSKEY_CREDENTIAL");

    const revoked = await service({
      userId: ACTOR,
      activatedAt: new Date(),
      revokedAt: new Date(),
      lockedAt: null,
    }).checkAdminCapability({
      actorUserId: ACTOR as never,
      capability: "admin_break_glass",
      passkeyCredentialId: Buffer.from("revoked").toString("base64url"),
    });
    expect(revoked.reasonCode).toBe("DENIED_PASSKEY_CREDENTIAL");

    const locked = await service({
      userId: ACTOR,
      activatedAt: new Date(),
      revokedAt: null,
      lockedAt: new Date(),
    }).checkAdminCapability({
      actorUserId: ACTOR as never,
      capability: "admin_break_glass",
      passkeyCredentialId: Buffer.from("locked").toString("base64url"),
    });
    expect(locked.reasonCode).toBe("DENIED_PASSKEY_CREDENTIAL");

    const unknown = await service(null).checkAdminCapability({
      actorUserId: ACTOR as never,
      capability: "admin_break_glass",
      passkeyCredentialId: Buffer.from("missing").toString("base64url"),
    });
    expect(unknown.reasonCode).toBe("DENIED_PASSKEY_CREDENTIAL");

    const foreign = await service({ ...liveRow, userId: OTHER }).checkAdminCapability({
      actorUserId: ACTOR as never,
      capability: "admin_break_glass",
      passkeyCredentialId: Buffer.from("other").toString("base64url"),
    });
    expect(foreign.reasonCode).toBe("DENIED_PASSKEY_CREDENTIAL");

    const link = await service(null).checkAdminCapability({
      actorUserId: ACTOR as never,
      capability: "admin_break_glass",
    });
    expect(link.reasonCode).not.toBe("DENIED_PASSKEY_CREDENTIAL");

    const live = await service(liveRow).checkAdminCapability({
      actorUserId: ACTOR as never,
      capability: "admin_break_glass",
      passkeyCredentialId: Buffer.from("live").toString("base64url"),
    });
    expect(live.reasonCode).not.toBe("DENIED_PASSKEY_CREDENTIAL");
  });

  it("refuses admin context for a credential that is not this person's", async () => {
    await expect(
      service({ ...liveRow, userId: OTHER }).adminContext(
        ACTOR,
        Buffer.from("other").toString("base64url"),
      ),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      details: { reasonCode: "DENIED_PASSKEY_CREDENTIAL" },
    });
  });

  it("rejects a credential id that is not base64url or that does not fit", async () => {
    const malformed = await service(liveRow).checkAdminCapability({
      actorUserId: ACTOR as never,
      capability: "admin_audit_export",
      passkeyCredentialId: "not credential id",
    });
    expect(malformed.reasonCode).toBe("DENIED_PASSKEY_CREDENTIAL");

    const oversized = await service(liveRow).checkAdminCapability({
      actorUserId: ACTOR as never,
      capability: "admin_audit_export",
      passkeyCredentialId: "A".repeat(1368),
    });
    expect(oversized.reasonCode).toBe("DENIED_PASSKEY_CREDENTIAL");
  });
});
