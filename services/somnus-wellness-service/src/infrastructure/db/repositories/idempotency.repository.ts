import { and, count, eq, lte } from "drizzle-orm";
import type { PersonScope } from "../../../domain/person-scope.js";
import type { WellnessExecutor } from "../executor.js";
import { idempotencyRecords } from "../schema/index.js";

export type IdempotencyRecord = {
  deviceId: string;
  idempotencyKey: string;
  deviceSeq: number;
  position: number;
};

/** Processed keys (ADR 0036 §2). Every query is scoped to the person (ADR 0034 §4). */
export class IdempotencyRepository {
  constructor(private readonly db: WellnessExecutor) {}

  async has(scope: PersonScope, deviceId: string, idempotencyKey: string): Promise<boolean> {
    const [row] = await this.db
      .select({ position: idempotencyRecords.position })
      .from(idempotencyRecords)
      .where(
        and(
          eq(idempotencyRecords.userId, scope.userId),
          eq(idempotencyRecords.deviceId, deviceId),
          eq(idempotencyRecords.idempotencyKey, idempotencyKey),
        ),
      );
    return row !== undefined;
  }

  async record(scope: PersonScope, record: IdempotencyRecord): Promise<void> {
    await this.db.insert(idempotencyRecords).values({ userId: scope.userId, ...record });
  }

  /** Drops the keys of the device's items numbered at or below `deviceSeq`. */
  async dropThrough(scope: PersonScope, deviceId: string, deviceSeq: number): Promise<void> {
    await this.db
      .delete(idempotencyRecords)
      .where(
        and(
          eq(idempotencyRecords.userId, scope.userId),
          eq(idempotencyRecords.deviceId, deviceId),
          lte(idempotencyRecords.deviceSeq, deviceSeq),
        ),
      );
  }

  async count(scope: PersonScope, deviceId: string): Promise<number> {
    const [row] = await this.db
      .select({ n: count() })
      .from(idempotencyRecords)
      .where(
        and(eq(idempotencyRecords.userId, scope.userId), eq(idempotencyRecords.deviceId, deviceId)),
      );
    return row?.n ?? 0;
  }

  /** The person's records, oldest position first. */
  async list(scope: PersonScope): Promise<IdempotencyRecord[]> {
    return this.db
      .select({
        deviceId: idempotencyRecords.deviceId,
        idempotencyKey: idempotencyRecords.idempotencyKey,
        deviceSeq: idempotencyRecords.deviceSeq,
        position: idempotencyRecords.position,
      })
      .from(idempotencyRecords)
      .where(eq(idempotencyRecords.userId, scope.userId))
      .orderBy(idempotencyRecords.position);
  }
}
