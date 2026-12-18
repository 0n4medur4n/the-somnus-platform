import { Injectable } from "@nestjs/common";
import type {
  AdminCapabilityCheckRequest,
  AdminCapabilityCheckResponse,
  AdminContextResponse,
  AuthorizationCheckRequest,
  AuthorizationCheckResponse,
} from "@somnus/api-contracts";
import { UUIDv7 } from "@somnus/api-contracts";
import { ErrorCode, SomnusError } from "@somnus/errors";
import {
  AccessGrantsRepository,
  OrganizationMembershipsRepository,
  ProfessionalProfilesRepository,
  RoleAssignmentsRepository,
  RolesRepository,
  UsersRepository,
} from "../../infrastructure/db/repositories/index.js";
import { PasskeyCredentialsRepository } from "../../infrastructure/db/repositories/passkey-credentials.repository.js";
import { ConsentService } from "../../modules/consent/consent.service.js";
import {
  capabilitiesFor,
  evaluateAdminCapability,
  internalRolesOf,
} from "./admin-capability-policy.js";
import { evaluateAccess } from "./authorization-policy.js";
import { passkeyCredentialBlocks } from "./passkey-credential.js";

/**
 * Impure shell around the pure policy (authorization-policy.ts):
 * resolves every fact the policy needs from the Checkpoint 6.1
 * repositories, then hands off to evaluateAccess. No authorization
 * *logic* lives here -- only fact-gathering and response shaping.
 */
@Injectable()
export class AuthorizationService {
  constructor(
    private readonly users: UsersRepository,
    private readonly roleAssignments: RoleAssignmentsRepository,
    private readonly roles: RolesRepository,
    private readonly memberships: OrganizationMembershipsRepository,
    private readonly professionalProfiles: ProfessionalProfilesRepository,
    private readonly accessGrants: AccessGrantsRepository,
    private readonly consentService: ConsentService,
    private readonly passkeys: PasskeyCredentialsRepository,
  ) {}

  /**
   * The admin console gate (Addendum A §A2.2 / Checkpoint 15.1). A separate
   * decision from `check()` on purpose: admin capabilities are platform-scoped
   * and role-driven, with no subject, no organization, no grant and no consent
   * to consider. Sharing the clinical path would have meant widening a contract
   * that Checkpoint 6.3's immutable suite deliberately freezes.
   */
  async checkAdminCapability(
    request: AdminCapabilityCheckRequest,
  ): Promise<AdminCapabilityCheckResponse> {
    if (await this.passkeyBlocks(request.actorUserId, request.passkeyCredentialId)) {
      return {
        allowed: false,
        decisionId: UUIDv7(),
        reasonCode: "DENIED_PASSKEY_CREDENTIAL",
      };
    }
    const { actorStatus, actorRoleKeys } = await this.actorFacts(request.actorUserId);
    const decision = evaluateAdminCapability({
      actorStatus,
      actorRoleKeys,
      capability: request.capability,
    });
    return { allowed: decision.allowed, decisionId: UUIDv7(), reasonCode: decision.reasonCode };
  }

  /**
   * Everything the console shell needs in one round trip: which internal roles
   * the actor holds and which capabilities those resolve to. External roles are
   * filtered out -- an admin who is also a professional must not be able to read
   * that from here.
   */
  async adminContext(
    actorUserId: string,
    passkeyCredentialId?: string,
  ): Promise<AdminContextResponse> {
    if (await this.passkeyBlocks(actorUserId, passkeyCredentialId)) {
      throw new SomnusError(ErrorCode.FORBIDDEN, "Not allowed in the admin console.", {
        correlationId: "authorization",
        details: { reasonCode: "DENIED_PASSKEY_CREDENTIAL" },
      });
    }
    const { actorStatus, actorRoleKeys } = await this.actorFacts(actorUserId);
    return {
      roleKeys: internalRolesOf(actorRoleKeys),
      capabilities: capabilitiesFor(actorStatus, actorRoleKeys),
    };
  }

  /** Account status + active role keys: the facts both admin decisions need. */
  private async actorFacts(actorUserId: string) {
    const actor = await this.users.findById(actorUserId);
    const assignments = await this.roleAssignments.listActiveForUser({ userId: actorUserId });
    const roleRows =
      assignments.length > 0
        ? await this.roles.findManyByIds(assignments.map((a) => a.roleId))
        : [];
    return {
      // A missing actor is treated as deleted, matching check() below.
      actorStatus: actor?.status ?? ("deleted" as const),
      actorRoleKeys: roleRows.map((r) => r.key),
    };
  }

  /**
   * A presented passkey id blocks the decision when it is not an active
   * credential of this actor. No id means the caller is not a passkey session.
   */
  private async passkeyBlocks(actorUserId: string, passkeyCredentialId?: string): Promise<boolean> {
    if (passkeyCredentialId === undefined) return false;
    const bytes = credentialIdBytes(passkeyCredentialId);
    if (!bytes) return true;
    const row = await this.passkeys.findByCredentialId(bytes);
    if (!row) return passkeyCredentialBlocks(actorUserId, null);
    const active = row.activatedAt !== null && row.revokedAt === null && row.lockedAt === null;
    return passkeyCredentialBlocks(actorUserId, { userId: row.userId, active });
  }

  async check(request: AuthorizationCheckRequest): Promise<AuthorizationCheckResponse> {
    const actor = await this.users.findById(request.actorUserId);
    // An actor that does not exist is treated the same as "deleted":
    // the policy denies with DENIED_ACTOR_ACCOUNT_INACTIVE either way.
    const actorStatus = actor?.status ?? "deleted";

    const assignments = await this.roleAssignments.listActiveForUser({
      userId: request.actorUserId,
    });
    const roleRows =
      assignments.length > 0
        ? await this.roles.findManyByIds(assignments.map((a) => a.roleId))
        : [];
    const actorRoleKeys = roleRows.map((r) => r.key);

    let actorMembership:
      | { organizationId: string; status: "active" | "inactive" | "removed" }
      | undefined;
    if (request.organizationId) {
      const membership = await this.memberships.findByOrgAndUser({
        organizationId: request.organizationId,
        userId: request.actorUserId,
      });
      if (membership) {
        actorMembership = { organizationId: membership.organizationId, status: membership.status };
      }
    }

    let verificationStatus: "pending" | "verified" | "rejected" | undefined;
    if (actorRoleKeys.includes("professional")) {
      const profile = await this.professionalProfiles.findByUser({ userId: request.actorUserId });
      verificationStatus = profile?.verificationStatus;
    }

    let accessGrant:
      | {
          id: string;
          organizationId?: string;
          status: "active" | "revoked" | "expired";
          expiresAt?: Date;
        }
      | undefined;
    if (request.action === "read_clinical_data") {
      const grant = await this.accessGrants.findLatestGrant({
        userId: request.subjectUserId,
        professionalUserId: request.actorUserId,
      });
      if (grant) {
        accessGrant = {
          id: grant.id,
          status: grant.status,
          ...(grant.organizationId ? { organizationId: grant.organizationId } : {}),
          ...(grant.expiresAt ? { expiresAt: grant.expiresAt } : {}),
        };
      }
    }

    // Only read_clinical_data ever consults consentWithdrawn (see
    // authorization-policy.ts) -- skip the call for every other
    // action. The subject is the person whose data would be
    // processed, so their consent is what's checked, never the
    // actor's. ConsentService.check() reflects an explicit withdrawal
    // only (build plan §20 Checkpoint 7.1): a subject who has never
    // interacted with consent at all is not "withdrawn", so this
    // cannot newly deny any pre-existing self-access or access-grant
    // path that predates the consent module.
    let consentWithdrawn = false;
    if (request.action === "read_clinical_data") {
      const consentStatus = await this.consentService.check({
        userId: request.subjectUserId,
        purposeKey: "health_data_processing",
      });
      consentWithdrawn = consentStatus.withdrawn;
    }

    const decision = evaluateAccess({
      now: new Date(),
      actorUserId: request.actorUserId,
      actorStatus,
      actorRoleKeys,
      subjectUserId: request.subjectUserId,
      action: request.action,
      ...(request.organizationId ? { organizationId: request.organizationId } : {}),
      ...(actorMembership ? { actorMembership } : {}),
      ...(verificationStatus ? { actorProfessionalVerificationStatus: verificationStatus } : {}),
      ...(accessGrant ? { accessGrant } : {}),
      consentWithdrawn,
    });

    return {
      allowed: decision.allowed,
      decisionId: UUIDv7(),
      reasonCode: decision.reasonCode,
      ...(decision.constraints ? { constraints: decision.constraints } : {}),
    };
  }
}

function credentialIdBytes(value: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length === 0 || bytes.length > 1023) return null;
  return bytes;
}
