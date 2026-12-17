import { Inject, Injectable, Optional } from "@nestjs/common";
import {
  type MeResponse,
  MeResponseSchema,
  OwnAssessmentsResponseSchema,
  type ProfilePatchRequest,
} from "@somnus/api-contracts";
import type { CloudRunClient } from "@somnus/cloud-run-client";
import { ErrorCode, SomnusError } from "@somnus/errors";
import { ACCOUNT_ERASURE_STEP, type AccountErasureStep } from "../../common/account-erasure.js";
import { correlationOf, requireSession } from "../../common/composition.util.js";
import { ACTOR_ID_HEADER } from "../../infrastructure/internal-clients/headers.js";
import {
  IDENTITY_CLIENT,
  MORPHEO_CLIENT,
  REPORT_CLIENT,
  WORKER_CLIENT,
} from "../../infrastructure/internal-clients/internal-clients.module.js";
import {
  PROFILE_PHOTO_STORE,
  type ProfilePhotoStore,
  type StoredPhoto,
} from "../../infrastructure/storage/profile-photo-store.js";
import { ActorResolver } from "../sessions/actor-resolver.service.js";
import { type SessionRecord, SessionService } from "../sessions/session.service.js";
import { inspectProfilePhoto } from "./profile-photo.js";

/**
 * `/v1/me` composition (build plan §5.3 / §20 Checkpoint 8.2). edge-api
 * resolves the actor, forwards it plus the correlation id to the
 * private identity service, and returns the identity response. No
 * business logic and no database live here -- this is a BFF.
 */
@Injectable()
export class MeService {
  constructor(
    @Inject(IDENTITY_CLIENT) private readonly identity: CloudRunClient,
    @Inject(MORPHEO_CLIENT) private readonly morpheo: CloudRunClient,
    private readonly actorResolver: ActorResolver,
    private readonly sessions: SessionService,
    @Inject(PROFILE_PHOTO_STORE) private readonly photos: ProfilePhotoStore,
    @Inject(WORKER_CLIENT) private readonly worker: CloudRunClient,
    @Inject(REPORT_CLIENT) private readonly report: CloudRunClient,
    @Optional()
    @Inject(ACCOUNT_ERASURE_STEP)
    private readonly moreErasure?: AccountErasureStep,
  ) {}

  private actorOf(session: SessionRecord | undefined, correlationId: string): Promise<string> {
    return this.actorResolver.resolve(requireSession(session, correlationId), correlationId);
  }

  /**
   * Stores the photo under the person's own id, then tells identity there is
   * one. The bytes never reach identity; only the fact that a photo exists.
   */
  async setPhoto(
    session: SessionRecord | undefined,
    bytes: unknown,
    declaredType: string,
    rawCorrelationId?: string,
  ): Promise<void> {
    const correlationId = correlationOf(rawCorrelationId);
    const actorId = await this.actorOf(session, correlationId);
    if (!Buffer.isBuffer(bytes)) {
      throw new SomnusError(ErrorCode.VALIDATION_FAILED, "A WebP or JPEG image is required.", {
        correlationId,
      });
    }
    const inspection = inspectProfilePhoto(bytes, declaredType);
    if (!inspection.ok) {
      throw new SomnusError(ErrorCode.VALIDATION_FAILED, "The photo was not accepted.", {
        correlationId,
        details: { reason: inspection.reason },
      });
    }
    await this.photos.put(actorId, { bytes, type: inspection.type });
    await this.identity.put("/v1/me/profile/photo", {
      correlationId,
      headers: { [ACTOR_ID_HEADER]: actorId },
      body: { present: true },
    });
  }

  /** The person's own photo, or NOT_FOUND. */
  async getPhoto(
    session: SessionRecord | undefined,
    rawCorrelationId?: string,
  ): Promise<StoredPhoto> {
    const correlationId = correlationOf(rawCorrelationId);
    const actorId = await this.actorOf(session, correlationId);
    const photo = await this.photos.get(actorId);
    if (!photo) {
      throw new SomnusError(ErrorCode.NOT_FOUND, "No profile photo.", { correlationId });
    }
    return photo;
  }

  async removePhoto(session: SessionRecord | undefined, rawCorrelationId?: string): Promise<void> {
    const correlationId = correlationOf(rawCorrelationId);
    const actorId = await this.actorOf(session, correlationId);
    await this.photos.remove(actorId);
    await this.identity.put("/v1/me/profile/photo", {
      correlationId,
      headers: { [ACTOR_ID_HEADER]: actorId },
      body: { present: false },
    });
  }

  async getMe(session: SessionRecord | undefined, rawCorrelationId?: string): Promise<MeResponse> {
    const correlationId = correlationOf(rawCorrelationId);
    const actorId = await this.actorResolver.resolve(
      requireSession(session, correlationId),
      correlationId,
    );

    const response = await this.identity.get("/v1/me", {
      correlationId,
      headers: { [ACTOR_ID_HEADER]: actorId },
    });

    const parsed = MeResponseSchema.safeParse(response.body);
    if (!parsed.success) {
      throw new SomnusError(ErrorCode.INTERNAL, "Unexpected identity response.", { correlationId });
    }
    return parsed.data;
  }

  async patchProfile(
    session: SessionRecord | undefined,
    body: ProfilePatchRequest,
    rawCorrelationId?: string,
  ): Promise<void> {
    const correlationId = correlationOf(rawCorrelationId);
    const actorId = await this.actorResolver.resolve(
      requireSession(session, correlationId),
      correlationId,
    );

    await this.identity.patch("/v1/me/profile", {
      correlationId,
      headers: { [ACTOR_ID_HEADER]: actorId },
      body,
    });
  }

  /**
   * Account deletion (build plan §21 / Checkpoint 13.2, right to erasure). The
   * edge orchestrates: erase the stored reports of the user's saved assessments
   * (the report service knows them only by assessment id, so the edge names
   * them first), erase the user's assessments in Morpheo, erase their staff
   * Drive identity in the worker (ADR 0019 -- a no-op for anyone who never set it
   * up), erase the emails the worker sent them (ADR 0025), erase the profile
   * photo from edge-api's own bucket, erase the person's Mi Sueño data when the
   * account is a listed Mi Sueño test account (ADR 0035 §6, owner decision C12;
   * for everyone else this step calls nothing), erase the identity account (and its isolated
   * consent), then erase how they sign in: every session document and the
   * Firebase Authentication account, which also kills the cookie at once.
   * Each service owns and erases its own data (§7).
   *
   * The identity account goes after everything that can still fail, and the
   * sign-in identity last: a failure before the identity account leaves the
   * person able to try again.
   */
  async deleteAccount(
    session: SessionRecord | undefined,
    rawCorrelationId?: string,
  ): Promise<void> {
    const correlationId = correlationOf(rawCorrelationId);
    const record = requireSession(session, correlationId);
    const actorId = await this.actorResolver.resolve(record, correlationId);

    const own = await this.morpheo.get("/internal/v1/assessments/mine", {
      correlationId,
      headers: { [ACTOR_ID_HEADER]: actorId },
    });
    const parsed = OwnAssessmentsResponseSchema.safeParse(own.body);
    if (!parsed.success) {
      throw new SomnusError(ErrorCode.INTERNAL, "Unexpected morpheo response.", { correlationId });
    }
    const assessmentIds = parsed.data.assessments.map((assessment) => assessment.sessionId);
    if (assessmentIds.length > 0) {
      await this.report.post("/internal/v1/reports/person/delete", {
        correlationId,
        body: { assessmentIds },
      });
    }
    await this.morpheo.post("/internal/v1/maintenance/user-assessments/delete", {
      correlationId,
      body: { userId: actorId },
    });
    await this.worker.post("/internal/v1/drive/account/erase", {
      correlationId,
      headers: { [ACTOR_ID_HEADER]: actorId },
    });
    if (record.email) {
      await this.worker.post("/internal/v1/notifications/recipient/erase", {
        correlationId,
        body: { email: record.email },
      });
    }
    await this.photos.remove(actorId);
    await this.moreErasure?.erase(actorId, correlationId);
    await this.identity.delete("/v1/me", {
      correlationId,
      headers: { [ACTOR_ID_HEADER]: actorId },
    });
    await this.sessions.eraseSignInIdentity(record.firebaseUid);
  }
}
