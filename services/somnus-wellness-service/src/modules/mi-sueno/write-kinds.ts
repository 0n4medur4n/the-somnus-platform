import { type WriteKindHandler, WriteKindRegistry } from "../../domain/write-kinds.js";
import type { WellnessExecutor } from "../../infrastructure/db/executor.js";

export type WellnessWriteKind = WriteKindHandler<WellnessExecutor>;
export type WellnessWriteKinds = WriteKindRegistry<WellnessExecutor>;

/**
 * The write kinds production registers. EMPTY in B2 (owner decision C6): no
 * diary, flag or other data-bearing kind until a later phase adds one with its
 * table, schema and tests. Every item is refused with UNKNOWN_KIND until then.
 */
export const PRODUCTION_WRITE_KINDS: ReadonlyArray<WellnessWriteKind> = [];

export const WRITE_KINDS = Symbol("WRITE_KINDS");

export function productionWriteKinds(): WellnessWriteKinds {
  return new WriteKindRegistry(PRODUCTION_WRITE_KINDS);
}
