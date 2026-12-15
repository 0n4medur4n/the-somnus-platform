import { and, eq } from "drizzle-orm";
import type { PersonScope } from "../../../domain/person-scope.js";
import type { WellnessExecutor } from "../executor.js";
import { devices } from "../schema/index.js";

export type DeviceRow = { secretHash: string; maxDeviceSeq: number };

const MYSQL_DUPLICATE_ENTRY = 1062;

/** A person's devices. Every query is scoped to the person (ADR 0034 §4). */
export class DevicesRepository {
  constructor(private readonly db: WellnessExecutor) {}

  /** The person's device, locked until commit; null if the person has no such device. */
  async findForUpdate(scope: PersonScope, deviceId: string): Promise<DeviceRow | null> {
    const [row] = await this.db
      .select({ secretHash: devices.secretHash, maxDeviceSeq: devices.maxDeviceSeq })
      .from(devices)
      .where(and(eq(devices.userId, scope.userId), eq(devices.deviceId, deviceId)))
      .for("update");
    return row ?? null;
  }

  /**
   * Registers a device for the person. False when the id is already taken,
   * which can only be another person's device: the caller refuses the request.
   */
  async register(scope: PersonScope, deviceId: string, secretHash: string): Promise<boolean> {
    try {
      await this.db.insert(devices).values({ deviceId, userId: scope.userId, secretHash });
      return true;
    } catch (error) {
      if (isDuplicate(error)) return false;
      throw error;
    }
  }

  async setHighWater(scope: PersonScope, deviceId: string, deviceSeq: number): Promise<void> {
    await this.db
      .update(devices)
      .set({ maxDeviceSeq: deviceSeq })
      .where(and(eq(devices.userId, scope.userId), eq(devices.deviceId, deviceId)));
  }

  /** The highest deviceSeq processed for the person's device; 0 if there is none. */
  async highWater(scope: PersonScope, deviceId: string): Promise<number> {
    const [row] = await this.db
      .select({ maxDeviceSeq: devices.maxDeviceSeq })
      .from(devices)
      .where(and(eq(devices.userId, scope.userId), eq(devices.deviceId, deviceId)));
    return row?.maxDeviceSeq ?? 0;
  }
}

function isDuplicate(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    if ((current as { errno?: unknown }).errno === MYSQL_DUPLICATE_ENTRY) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}
