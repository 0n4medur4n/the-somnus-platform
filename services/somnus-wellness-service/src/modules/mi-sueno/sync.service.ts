import { Inject, Injectable } from "@nestjs/common";
import {
  type MiSuenoRefusalCode,
  type MiSuenoSyncItem,
  type MiSuenoSyncItemResult,
  type MiSuenoSyncRequest,
  type MiSuenoSyncResponse,
  MiSuenoSyncResponseSchema,
} from "@somnus/api-contracts";
import { ErrorCode, SomnusError } from "@somnus/errors";
import { deviceSecretMatches, hashDeviceSecret } from "../../domain/device-secret.js";
import type { PersonScope } from "../../domain/person-scope.js";
import { decideBySequence, keysDroppedThrough } from "../../domain/sync-decision.js";
import { DevicesRepository } from "../../infrastructure/db/repositories/devices.repository.js";
import { IdempotencyRepository } from "../../infrastructure/db/repositories/idempotency.repository.js";
import { PersonSequencesRepository } from "../../infrastructure/db/repositories/person-sequences.repository.js";
import type { WellnessDb } from "../../infrastructure/db/wellness-db.client.js";
import { WELLNESS_DB } from "../../infrastructure/db/wellness-db.module.js";
import { type WellnessWriteKind, type WellnessWriteKinds, WRITE_KINDS } from "./write-kinds.js";

/**
 * THE write path of Mi Sueño (ADR 0036 §2, §4; test 5): the only code that
 * assigns a receive position or records a processed key. One transaction per
 * request:
 *
 * 1. lock the person's sequence row (one person's writes apply one at a time);
 * 2. find the device, or register it on first use; a wrong secret, or an id
 *    that is another person's device, refuses the whole request with 401;
 * 3. decide each item in device order; an applied item takes the next
 *    position, runs its kind's handler and records its key;
 * 4. store the new high-water mark and drop keys older than the last 1,000.
 *
 * It logs nothing: no kind, payload or identifier reaches a log line.
 */
@Injectable()
export class SyncService {
  constructor(
    @Inject(WELLNESS_DB) private readonly db: WellnessDb,
    @Inject(WRITE_KINDS) private readonly kinds: WellnessWriteKinds,
  ) {}

  async sync(scope: PersonScope, request: MiSuenoSyncRequest): Promise<MiSuenoSyncResponse> {
    const response = await this.db.transaction(
      async (tx) => {
        const sequences = new PersonSequencesRepository(tx);
        const devices = new DevicesRepository(tx);
        const keys = new IdempotencyRepository(tx);

        await sequences.lock(scope);
        const startHighWater = await this.authenticateDevice(scope, devices, request);
        let highWater = startHighWater;
        const results: MiSuenoSyncItemResult[] = [];

        for (const item of request.items) {
          const isNext = item.deviceSeq === highWater + 1;
          const keyKnown = isNext && (await keys.has(scope, request.deviceId, item.idempotencyKey));
          const decision = decideBySequence(item.deviceSeq, highWater, keyKnown);
          const key = item.idempotencyKey;

          if (decision.action === "replay") {
            if (decision.consumesSeq) {
              highWater = item.deviceSeq;
              results.push({ idempotencyKey: key, outcome: "replayed" });
              continue;
            }
            // A number already consumed. Its key is recorded only if the item
            // applied; with no record it was refused, or it applied so long ago
            // that its key was dropped. The refusal checks are deterministic, so
            // repeating them gives the first answer again, without storing any
            // result (ADR 0036 test 6).
            const recorded = await keys.has(scope, request.deviceId, key);
            const checked = recorded ? undefined : this.check(item);
            results.push(
              checked !== undefined && "refusal" in checked
                ? { idempotencyKey: key, outcome: "refused", code: checked.refusal }
                : { idempotencyKey: key, outcome: "replayed" },
            );
            continue;
          }
          if (decision.action === "refuse-gap") {
            results.push({ idempotencyKey: key, outcome: "refused", code: "SEQUENCE_GAP" });
            continue;
          }

          // A refused item is final too (ADR 0036 §2): its number is consumed so
          // the device moves on, and it gets no position and no key record.
          highWater = item.deviceSeq;
          const checked = this.check(item);
          if ("refusal" in checked) {
            results.push({ idempotencyKey: key, outcome: "refused", code: checked.refusal });
            continue;
          }
          const { handler, payload } = checked;
          const position = await sequences.nextPosition(scope);
          await handler.apply(tx, scope, payload, position);
          await keys.record(scope, {
            deviceId: request.deviceId,
            idempotencyKey: key,
            deviceSeq: item.deviceSeq,
            position,
          });
          results.push({ idempotencyKey: key, outcome: "applied" });
        }

        if (highWater !== startHighWater) {
          await devices.setHighWater(scope, request.deviceId, highWater);
          await keys.dropThrough(scope, request.deviceId, keysDroppedThrough(highWater));
        }
        return { results, deviceHighWater: highWater };
      },
      { isolationLevel: "read committed" },
    );
    return MiSuenoSyncResponseSchema.parse(response);
  }

  /**
   * The checks that refuse an item for what it is, not for when it arrives:
   * an unknown kind, or a payload its kind's schema rejects. Deterministic for
   * a given release, so a retry gets the same answer.
   */
  private check(
    item: MiSuenoSyncItem,
  ):
    | { refusal: Exclude<MiSuenoRefusalCode, "SEQUENCE_GAP"> }
    | { handler: WellnessWriteKind; payload: unknown } {
    const handler = this.kinds.get(item.kind);
    if (handler === undefined) return { refusal: "UNKNOWN_KIND" };
    const payload = handler.payload.safeParse(item.payload);
    if (!payload.success) return { refusal: "INVALID_PAYLOAD" };
    return { handler, payload: payload.data };
  }

  /** The device's high-water mark, after checking (or registering) its secret. */
  private async authenticateDevice(
    scope: PersonScope,
    devices: DevicesRepository,
    request: MiSuenoSyncRequest,
  ): Promise<number> {
    const device = await devices.findForUpdate(scope, request.deviceId);
    if (device === null) {
      const secretHash = hashDeviceSecret(request.deviceSecret);
      if (await devices.register(scope, request.deviceId, secretHash)) return 0;
      throw unknownDevice();
    }
    if (!deviceSecretMatches(request.deviceSecret, device.secretHash)) throw unknownDevice();
    return device.maxDeviceSeq;
  }
}

/**
 * The same answer for a wrong secret and for another person's device id: the
 * device then asks the status route (ADR 0035 §6).
 */
function unknownDevice(): SomnusError {
  return new SomnusError(ErrorCode.UNAUTHENTICATED, "Unknown device.", {
    correlationId: "mi-sueno",
  });
}
