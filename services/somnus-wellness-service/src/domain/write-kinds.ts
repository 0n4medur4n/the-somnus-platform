import { MiSuenoSyncKindSchema } from "@somnus/api-contracts";
import type { z } from "zod";
import type { PersonScope } from "./person-scope.js";

/**
 * One handler per write kind (owner decision C6). Production code registers
 * none in B2: every kind is refused with UNKNOWN_KIND until a later phase adds
 * one, with its own table, payload schema and tests. Tests register test-only
 * kinds; production wiring never sees them.
 *
 * `apply` runs inside the sync transaction, after the person's row is locked
 * and with the receive position the write gets (ADR 0036 §4).
 */
export type WriteKindHandler<Tx> = {
  readonly kind: string;
  readonly payload: z.ZodType;
  apply(tx: Tx, scope: PersonScope, payload: unknown, position: number): Promise<void>;
};

export class WriteKindRegistry<Tx> {
  private readonly handlers = new Map<string, WriteKindHandler<Tx>>();

  constructor(handlers: ReadonlyArray<WriteKindHandler<Tx>>) {
    for (const handler of handlers) {
      if (!MiSuenoSyncKindSchema.safeParse(handler.kind).success) {
        throw new Error("a write kind must be a dotted lowercase token");
      }
      if (this.handlers.has(handler.kind)) {
        throw new Error("a write kind can only have one handler");
      }
      this.handlers.set(handler.kind, handler);
    }
  }

  get(kind: string): WriteKindHandler<Tx> | undefined {
    return this.handlers.get(kind);
  }

  kinds(): string[] {
    return [...this.handlers.keys()].sort();
  }
}
