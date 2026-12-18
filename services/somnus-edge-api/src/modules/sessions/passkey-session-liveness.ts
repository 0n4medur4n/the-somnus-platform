import type { CloudRunClient } from "@somnus/cloud-run-client";
import { ErrorCode, SomnusError } from "@somnus/errors";
import { type SessionRecord, type SessionService } from "./session.service.js";

/**
 * A passkey session carries the credential that created it (ADR 0027
 * decision 8, notes 1). Identity denies when that credential is not an
 * active credential of the session's user. This ends the session. A link
 * session has no credential id and is not asked. The actor and the
 * credential id are the session's, never a value from the request.
 */
export async function assertPasskeyCredentialAlive(
  identity: CloudRunClient | undefined,
  sessions: Pick<SessionService, "revoke">,
  session: SessionRecord,
  correlationId: string,
): Promise<void> {
  if (!session.passkeyCredentialId) return;
  // No client means this process cannot ask. Fail the request and leave the
  // session in place: an outage, or a missing client, must not wipe sessions.
  if (!identity) throw unauthenticated(correlationId);
  if (!session.somnusUserId) {
    await sessions.revoke(session.sessionId);
    throw unauthenticated(correlationId);
  }
  try {
    await identity.post("/internal/v1/authorization/admin-context", {
      correlationId,
      body: {
        actorUserId: session.somnusUserId,
        passkeyCredentialId: session.passkeyCredentialId,
      },
    });
  } catch (error) {
    if (!isPasskeyCredentialDenial(error)) throw error;
    await sessions.revoke(session.sessionId);
    throw unauthenticated(correlationId);
  }
}

function unauthenticated(correlationId: string): SomnusError {
  return new SomnusError(ErrorCode.UNAUTHENTICATED, "Authentication is required.", {
    correlationId,
  });
}

function isPasskeyCredentialDenial(error: unknown): boolean {
  if (!(error instanceof SomnusError)) return false;
  return error.details["reasonCode"] === "DENIED_PASSKEY_CREDENTIAL";
}
