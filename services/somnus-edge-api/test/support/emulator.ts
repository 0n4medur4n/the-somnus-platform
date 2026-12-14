/**
 * Helpers for the Firebase Auth + Firestore emulators the edge-api
 * integration tests run against. The emulators are started (and their
 * FIREBASE_AUTH_EMULATOR_HOST / FIRESTORE_EMULATOR_HOST env vars set)
 * by `firebase emulators:exec` -- see this service's package.json
 * `test` script and README. These helpers only talk to whatever the
 * env vars point at.
 */

export const TEST_PROJECT_ID = process.env["FIREBASE_PROJECT_ID"] ?? "somnus-dev-test";

/**
 * The project the Firestore emulator namespaces session documents under.
 *
 * Distinct from TEST_PROJECT_ID because the service now uses two projects: Auth
 * in the Firebase project, Firestore in the platform's own. Clearing the Auth
 * project's documents would wipe a namespace nothing writes to and leave real
 * sessions behind between tests. Mirrors `FIRESTORE_PROJECT_ID`'s default in
 * `edge-config.ts`; if that default changes, change this with it.
 */
export const TEST_FIRESTORE_PROJECT_ID = process.env["FIRESTORE_PROJECT_ID"] ?? "somnus-dev";

function authHost(): string {
  const host = process.env["FIREBASE_AUTH_EMULATOR_HOST"];
  if (!host) {
    throw new Error(
      "FIREBASE_AUTH_EMULATOR_HOST is not set. Run the edge-api tests via `firebase emulators:exec` (see README).",
    );
  }
  return host;
}

function firestoreHost(): string {
  const host = process.env["FIRESTORE_EMULATOR_HOST"];
  if (!host) {
    throw new Error(
      "FIRESTORE_EMULATOR_HOST is not set. Run the edge-api tests via `firebase emulators:exec` (see README).",
    );
  }
  return host;
}

/**
 * The emulator stamps `iat` on the current second. firebase-admin rejects the
 * token when that second is still ahead of this process, by as little as one
 * second, and the session endpoint turns that into a 401. Wait only for that
 * gap. A token more than two seconds early is not clock skew; the caller posts
 * it once and the 401 stands.
 */
export function waitUntilTokenIsIssued(idToken: string): Promise<void> {
  const payload = idToken.split(".")[1];
  if (payload === undefined) return Promise.resolve();
  let iat: unknown;
  try {
    iat = (JSON.parse(Buffer.from(payload, "base64url").toString()) as { iat?: unknown }).iat;
  } catch {
    return Promise.resolve();
  }
  if (typeof iat !== "number" || !Number.isFinite(iat)) return Promise.resolve();
  const ahead = iat * 1000 - Date.now();
  if (ahead <= 0 || ahead > 2000) return Promise.resolve();
  return new Promise((resolve) => {
    setTimeout(resolve, ahead);
  });
}

/** Create a user in the Auth emulator and return a real, valid ID token for it. */
export async function signUpTestUser(
  email: string,
  password = "password123",
): Promise<{ idToken: string; uid: string }> {
  const res = await fetch(
    `http://${authHost()}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    },
  );
  const json = (await res.json()) as { idToken?: string; localId?: string; error?: unknown };
  if (!json.idToken || !json.localId) {
    throw new Error(`Auth emulator signUp failed: ${JSON.stringify(json)}`);
  }
  await waitUntilTokenIsIssued(json.idToken);
  return { idToken: json.idToken, uid: json.localId };
}

/**
 * Craft a structurally valid but EXPIRED Firebase ID token. In
 * emulator mode, firebase-admin's verifyIdToken skips signature
 * verification but still enforces exp -- so an `alg:none` token with a
 * past `exp` is rejected with `auth/id-token-expired`, exactly the
 * negative case Checkpoint 8.1 requires (verified empirically before
 * writing this).
 */
export function makeExpiredIdToken(uid = "expiredUser", email = "expired@example.com"): string {
  const b64url = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const nowSec = Math.floor(Date.now() / 1000);
  const past = nowSec - 3600;
  const header = { alg: "none", typ: "JWT" };
  const payload = {
    iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
    aud: TEST_PROJECT_ID,
    sub: uid,
    user_id: uid,
    iat: past - 60,
    exp: past,
    auth_time: past - 60,
    email,
    firebase: { identities: {}, sign_in_provider: "password" },
  };
  return `${b64url(header)}.${b64url(payload)}.`;
}

/** Wipe all Auth emulator accounts between tests. */
export async function clearAuthEmulator(): Promise<void> {
  await fetch(`http://${authHost()}/emulator/v1/projects/${TEST_PROJECT_ID}/accounts`, {
    method: "DELETE",
  });
}

/** Wipe all Firestore emulator documents between tests. */
export async function clearFirestoreEmulator(): Promise<void> {
  await fetch(
    `http://${firestoreHost()}/emulator/v1/projects/${TEST_FIRESTORE_PROJECT_ID}/databases/(default)/documents`,
    { method: "DELETE" },
  );
}
