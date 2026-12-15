import { UUIDv7Schema } from "@somnus/api-contracts";

declare const PERSON_SCOPE: unique symbol;

/**
 * The one person a repository call may touch (ADR 0034 §4). Every repository
 * method takes it as its first argument and every query filters by it. It is
 * branded, so only `personScope()` can make one: a bare `{ userId }` or a
 * string does not type-check where a scope is required.
 */
export type PersonScope = Readonly<{ userId: string }> & { readonly [PERSON_SCOPE]: true };

/**
 * A scope for a Somnus user id (UUIDv7) in its canonical lowercase form, or
 * null for anything else. Uppercase is refused, never folded: user_id is
 * compared byte for byte in the database (binary collation), and identity
 * issues lowercase ids, so another spelling is not this person.
 */
export function personScope(userId: unknown): PersonScope | null {
  const parsed = UUIDv7Schema.safeParse(userId);
  if (!parsed.success || parsed.data !== parsed.data.toLowerCase()) return null;
  return Object.freeze({ userId: parsed.data }) as PersonScope;
}
