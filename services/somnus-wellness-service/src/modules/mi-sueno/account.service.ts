import { Inject, Injectable } from "@nestjs/common";
import type {
  MiSuenoDeviceStatusRequest,
  MiSuenoDeviceStatusResponse,
  MiSuenoEraseResponse,
  MiSuenoStateResponse,
} from "@somnus/api-contracts";
import { deviceSecretMatches, hashDeviceSecret } from "../../domain/device-secret.js";
import type { PersonScope } from "../../domain/person-scope.js";
import { DeviceStatusRepository } from "../../infrastructure/db/repositories/device-status.repository.js";
import { DevicesRepository } from "../../infrastructure/db/repositories/devices.repository.js";
import { ErasureRepository } from "../../infrastructure/db/repositories/erasure.repository.js";
import type { WellnessDb } from "../../infrastructure/db/wellness-db.client.js";
import { WELLNESS_DB } from "../../infrastructure/db/wellness-db.module.js";

/** Compared against when a device is unknown, so both answers cost one hash and one comparison. */
const NO_DEVICE_HASH = hashDeviceSecret("no device");

/** Reads and the erase. Nothing here writes Mi Sueño data: that is SyncService alone. */
@Injectable()
export class AccountService {
  constructor(@Inject(WELLNESS_DB) private readonly db: WellnessDb) {}

  async state(scope: PersonScope, deviceId: string): Promise<MiSuenoStateResponse> {
    return { deviceHighWater: await new DevicesRepository(this.db).highWater(scope, deviceId) };
  }

  /**
   * Every row of the person, in every table, in one transaction (ADR 0035 §6).
   * A second call finds nothing and answers the same.
   */
  async erase(scope: PersonScope): Promise<MiSuenoEraseResponse> {
    await this.db.transaction(async (tx) => {
      await new ErasureRepository(tx).eraseAll(scope);
    });
    return { erased: true };
  }

  /** "known" only for an existing device whose secret matches; nothing else is revealed. */
  async deviceStatus(request: MiSuenoDeviceStatusRequest): Promise<MiSuenoDeviceStatusResponse> {
    const stored = await new DeviceStatusRepository(this.db).secretHashOf(request.deviceId);
    const matches = deviceSecretMatches(request.deviceSecret, stored ?? NO_DEVICE_HASH);
    return { status: stored !== null && matches ? "known" : "unknown" };
  }
}
