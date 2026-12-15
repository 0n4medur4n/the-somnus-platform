import { eq } from "drizzle-orm";
import type { WellnessExecutor } from "../executor.js";
import { devices } from "../schema/index.js";

/**
 * THE ONE READ WITHOUT A PERSON SCOPE, and why (reported to the owner):
 * ADR 0035 §6 has a device whose session ended ask, anonymously, whether it
 * still exists. There is no person to scope by: the account may be gone. The
 * read is by the device's random id, it returns only the stored secret hash,
 * and the service answers only "known" (id exists and the secret matches) or
 * "unknown". The person-scope architecture test names this file as its only
 * exception besides the two of ADR 0034 §4.
 */
export class DeviceStatusRepository {
  constructor(private readonly db: WellnessExecutor) {}

  async secretHashOf(deviceId: string): Promise<string | null> {
    const [row] = await this.db
      .select({ secretHash: devices.secretHash })
      .from(devices)
      .where(eq(devices.deviceId, deviceId));
    return row?.secretHash ?? null;
  }
}
