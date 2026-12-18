/**
 * Whether a presented passkey blocks an admin decision (ADR 0027 notes 1).
 *
 * `undefined` means the caller sent no credential id. While the switch is
 * off, that absence is not a denial. `null` means an id was sent and it does
 * not name a credential. An inactive credential, or one owned by someone
 * else, is a denial.
 */
export function passkeyCredentialBlocks(
  actorUserId: string,
  credential: undefined | null | { readonly userId: string; readonly active: boolean },
): boolean {
  if (credential === undefined) return false;
  if (credential === null) return true;
  if (credential.userId !== actorUserId) return true;
  return !credential.active;
}
