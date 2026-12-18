# somnus-edge-api

The Somnus platform's public **BFF** (backend-for-frontend), the only
service reachable from the internet (build plan §5.3 / ADR 0008). It
verifies Firebase ID tokens, issues and revokes server-side session
cookies, and applies the §21 security baseline (CSRF, strict CORS, rate
limiting, request-size limits, secure cookies). It is **not** a
business-domain service: it holds no domain logic, **never connects to
TiDB** (enforced by an architectural test), and reaches the private
services only over authenticated internal calls via
`@somnus/cloud-run-client` (OIDC identity tokens).

Cloned from the `somnus-identity-service` NestJS template (Fastify +
helmet, structured JSON logging, correlation IDs, the §16 error shape,
the `SomnusExceptionFilter`, the OpenAPI generator, a multi-stage
non-root Dockerfile).

## Endpoints

| Method | Path | Description |
|---|---|---|
| GET | `/health/live` | Liveness probe. |
| GET | `/health/ready` | Readiness probe. |
| GET | `/version` | Service build info. |
| GET | `/docs` | Swagger UI for the generated OpenAPI doc. |
| POST | `/v1/sessions` | Exchange a Firebase ID token for a session cookie (login). |
| DELETE | `/v1/sessions/current` | Revoke the current session and clear its cookies (logout). |
| GET | `/v1/me` | Current actor's user + profiles, composed from identity (8.2). |
| PATCH | `/v1/me/profile` | Patch the individual profile via identity (8.2). |
| PUT | `/v1/me/photo` | Upload or replace the caller's profile photo: raw `image/webp`/`image/jpeg`, 1 MB, no EXIF/XMP (ADR 0018). |
| GET | `/v1/me/photo` | The caller's own profile photo, `Cache-Control: private`. |
| DELETE | `/v1/me/photo` | Remove the caller's profile photo. |
| GET | `/v1/assessments/mine` | The caller's own saved Morpheo assessments, newest first. |
| GET | `/v1/legal-documents/current` | Public: current legal documents, proxied from consent (8.2). |
| GET | `/v1/consents/current` | Actor's consent standing, proxied from consent (8.2). |
| POST | `/v1/consents` | Record consent, proxied from consent (8.2). |
| POST | `/v1/consents/:id/withdraw` | Withdraw consent, proxied from consent (8.2). |
| POST | `/v1/kids/sessions` | Start a guardian-authorized Kids evaluation. The optional `childSex` field belongs to that evaluation. |
| GET / POST | `/v1/kids/sessions/:sessionId/diary` | Read or record an accepted Kids v0.6 diary. Morpheo owns validation, access and storage. |
| GET | `/v1/mi-sueno/config` | Mi Sueño: `{ "enabled": true }` for a listed, consenting person; otherwise the gates' answer. No wellness call. |
| GET | `/v1/mi-sueno/state?deviceId=` | Mi Sueño: the device's high-water mark, proxied from wellness. |
| POST | `/v1/mi-sueno/sync` | Mi Sueño: the one write route, proxied from wellness (ADR 0036). CSRF-protected. |
| POST | `/v1/mi-sueno/device-status` | Mi Sueño, anonymous: whether a device still exists, `known` or `unknown` (ADR 0035 §6). No CSRF, 30 per 10 min per IP. |

## Composition (build plan §20 Checkpoint 8.2)

edge-api is a BFF: `/v1/me` and the consent routes are **proxied** to
the private `somnus-identity-service` (which hosts the consent module);
edge-api re-implements none of that logic. Internal calls go through
`@somnus/cloud-run-client`, which attaches a Google OIDC identity token
scoped to the downstream service's audience (Cloud Run IAM verifies
it), forwards the correlation id, and retries idempotent failures.

**Actor resolution.** The session (§10) carries only the Firebase uid.
Private services expect the internal Somnus user id in the
`x-somnus-actor-id` header, so on the first composed request edge-api
calls identity's internal `POST /internal/v1/users/resolve`
(Firebase-uid → Somnus user id) and **memoizes** the result on the
session document — every session pays that lookup at most once. A
Firebase user with no linked Somnus account surfaces as a clean `404`
(registration/provisioning is a separate flow, not this read path).

**Error normalization.** Downstream error bodies are mapped back to
`SomnusError` (`@somnus/cloud-run-client`) and rendered in the §16
error shape by the shared exception filter; a downstream timeout
becomes `UPSTREAM_UNAVAILABLE`.

Internal-call config: `IDENTITY_BASE_URL`, `IDENTITY_AUDIENCE` (OIDC
audience; defaults to the base URL), `INTERNAL_AUTH_MODE`
(`gcp` in production / `insecure-dev` for local/docker/tests, where
there is no metadata server), and `INTERNAL_TIMEOUT_MS`.

## Session flow (build plan §10)

1. The SPA authenticates with Firebase (Auth emulator locally) and gets an ID token.
2. `POST /v1/sessions` with `{ idToken }`. The edge API **verifies** the
   token (`firebase-admin`), then creates a server-side session. The
   session records `client` (`console` only when the request `Origin` is
   exactly `CONSOLE_ORIGIN`, otherwise `app`), `amr` (`email_link`, because
   the token's `password` provider does not name the email link and that is
   the only sign-in this repo enables), `authTime` (the verified token's
   `auth_time`, not the server clock) and `stepUpAt` (`null`). `createdAt`
   stays the server clock. None of this is returned, and none of it changes
   the cookie.
3. The response sets an **HttpOnly, Secure, SameSite** cookie carrying
   only an opaque, signed session id — never the token, never any
   identity data. The ID token is discarded after verification.
4. Every later request rides that cookie; `SessionGuard` validates it
   against the store on each request.
5. `DELETE /v1/sessions/current` revokes the session server-side and
   clears the cookies.

The session identifies the user by their **Firebase uid**; the mapping
to an internal Somnus user id is resolved lazily and memoized on the
session (see **Composition** above).

## Why a server-side (Firestore) session store

The obvious choice would be Firebase's own session cookies
(`createSessionCookie` / `verifySessionCookie`). We verified
empirically that they **work** against the Auth emulator — except
revocation: the emulator does not enforce `revokeRefreshTokens` (it
doesn't even advance `tokensValidAfterTime`), so
`verifySessionCookie(cookie, checkRevoked=true)` can never reject a
revoked session there. Since Checkpoint 8.1 requires the "revoked
session rejected" test to pass **against the docker-compose/emulator
stack**, Firebase-native revocation is unusable.

So sessions live in a **server-side store**: the cookie carries an
opaque session id; a Firestore document (`sessions/<id>`) holds
`{ firebaseUid, email, createdAt, expiresAt, revokedAt }`, and, on sessions
created now, `client`, `amr`, `authTime` and `stepUpAt`. A document from
before those fields is read as it is. `revoke()`
writes `revokedAt` and the very next `validate()` fails — revocation is
immediate and absolute, with no dependency on Firebase (exactly ADR
0006's "revoking a user means revoking the session"). Edge-api has no
TiDB connection (§5.3), and build plan §9 sanctions Firestore for
exactly this "short-lived session lookup".

`SessionService` never caches: each `validate()` is a fresh Firestore
read, which is the per-request revocation + expiry check.

## Hardening (build plan §21)

Applied once in `src/bootstrap/harden.ts`, shared verbatim by
production (`main.ts`) and the tests — a CSRF/rate-limit/cookie
negative test is only meaningful if the app under test is hardened
identically to production.

- **helmet** — security headers.
- **CORS** — strict, restricted to the two Firebase Hosting origins
  (`CORS_ORIGINS`), `credentials: true` for the cookie.
- **cookies** — `@fastify/cookie` with a signing secret; the session
  cookie is signed + HttpOnly.
- **rate limiting** — `@fastify/rate-limit`; over-limit 429s are mapped
  to the §16 `RATE_LIMITED` shape by the exception filter.
- **request-size limit** — Fastify `bodyLimit` (session bodies are tiny).
- **CSRF** — session-bound signed double-submit (`src/bootstrap/csrf-token.ts`):
  the token is an HMAC of the session id under a key derived from
  `COOKIE_SECRET`. The SPA receives it in the body of `POST /v1/sessions`
  and `GET /v1/sessions/csrf` and echoes it in `x-csrf-token`. A global
  preHandler requires it on every POST/PUT/PATCH/DELETE **except** the
  pre-session routes (`POST /v1/sessions`, the anonymous assessment, the
  invitation preview). A rejection is a 403 `FORBIDDEN` with
  `details.reason: "csrf"`, so the SPA knows to refresh and retry once.
- **one cookie** — the API sets exactly one cookie, `__session` (signed,
  HttpOnly). In deployed environments it is reached through Firebase
  Hosting at `api.thesomnus.com`, which forwards no other cookie
  (ADR 0016).

Cookie `Secure` is config-driven (`COOKIE_SECURE`): on in every
deployed environment, off for local plain-HTTP dev where a Secure
cookie would never be sent back.

## Configuration

Edge-specific config (`src/config/edge-config.ts`), validated at
startup:

| Env var | Default (local dev) | Notes |
|---|---|---|
| `FIREBASE_PROJECT_ID` | `somnus-dev` | Firebase project. |
| `FIREBASE_AUTH_EMULATOR_HOST` | (unset) | Set → firebase-admin uses the Auth emulator. |
| `FIRESTORE_EMULATOR_HOST` | (unset) | Set → Firestore client uses the emulator. |
| `SESSION_COOKIE_NAME` | `__session` | The only name Firebase Hosting forwards (ADR 0016). |
| `NODE_ENV` | (unset) | Only `development` and `test` count as local. Anything else, or nothing, is treated as deployed (the image sets `production`). |
| `COOKIE_SECRET` | dev fallback, local only | Signs the session cookie and keys the CSRF token. Outside local the service **refuses to start** unless it is set, at least 32 bytes, and not a development default or placeholder. |
| `COOKIE_SECRET_PREVIOUS` | (unset) | Rotation: the retired secret. Cookies and CSRF tokens made with it still verify; only `COOKIE_SECRET` signs. See `docs/security/session-cookies.md`. |
| `SESSION_TTL_SECONDS` | `604800` (7d) | |
| `COOKIE_SECURE` | `false` | `true` in every deployed env; deployed, `false` is refused at startup. |
| `COOKIE_SAMESITE` | `lax` | `lax` or `strict`; deployed, `none` is refused. |
| `COOKIE_DOMAIN` | (unset) | Deployed, setting it is refused: the cookie is host-only. |
| `CONSOLE_ORIGIN` | `https://console.thesomnus.com` | Exact `Origin` that records a session as `console`. Unset keeps this production value. Deployed, it must be `https://host` with a lowercase host and no path, query or whitespace, or the process refuses to start. Development and test may instead use `http://localhost` with an optional port. |
| `CORS_ORIGINS` | localhost dev origins | Comma-separated Hosting origins. |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` | `100` / `60000` | Global, keyed by client IP; `/health/live` counts too. Nothing in terraform, the deploy workflows or compose overrides these, so the defaults **are** the deployed limit. The Playwright stack raises `RATE_LIMIT_MAX` for itself (`scripts/e2e-stack.mjs`) because the whole suite shares one IP; `tests/e2e-rate-limit.test.ts` fails if that harness value ever stops diverging from this default. |
| `BODY_LIMIT_BYTES` | `65536` | |
| `PROFILE_PHOTOS_BUCKET` | (unset) | Private bucket for profile photos (ADR 0018). Unset: in memory locally; a production process refuses uploads. |
| `WELLNESS_BASE_URL` | (unset) | Mi Sueño (ADR 0034): the wellness service URL; `https` outside development and test. Unset, empty or invalid: Mi Sueño is off. |
| `WELLNESS_AUDIENCE` | (unset) | Mi Sueño: the OIDC audience for wellness. Unset or empty: off. |
| `MI_SUENO_TEST_ACCOUNTS` | (unset) | Mi Sueño: comma-separated lowercase UUIDv7 Somnus user ids (ADR 0034 §8). Unset, empty or `off`: off. Malformed: off, and one error line that names the variable, never its value. |
| `GEOIP_DB_PATH` | `/app/geoip/dbip-city-lite.mmdb` | The IP-to-place database for the emergency numbers (ADR 0033), built into the image. Missing or unreadable: every interview is placed as `--` (112), with one warning; never an error. |

## Tests

The integration tests run against the Firebase **Auth + Firestore
emulators**. They cover build plan §20 Checkpoint 8.1's required
cases: token-exchange happy path, forged token, expired token, cookie
attribute assertions, CSRF rejection, rate-limit 429, and revoked
session — plus a direct `SessionService` test (expiry, idempotent
revoke) and a `SessionGuard` unit test.

Run them with the emulators wrapped by `firebase emulators:exec`
(no Docker required — needs Java for the Firestore emulator):

```bash
cd services/somnus-edge-api
firebase emulators:exec --only auth,firestore \
  --project somnus-dev-test \
  --config test/firebase.emulators.json \
  "pnpm test"
```

`pnpm --filter @somnus/edge-api test` on its own expects the emulators
to already be running with `FIREBASE_AUTH_EMULATOR_HOST` /
`FIRESTORE_EMULATOR_HOST` set (the wrapper above sets them). CI runs
the same `emulators:exec` wrapper (see `.github/workflows/ci.yml`, the
`edge-api` job).

### The one non-obvious emulator gotcha

The "expired token" negative test can't wait for a real token to
expire. Instead it crafts a structurally valid `alg:none` JWT with a
past `exp`: in emulator mode `verifyIdToken` skips signature
verification but still enforces `exp`, so it rejects the token with
`auth/id-token-expired` (verified empirically before relying on it).

## OpenAPI

```bash
pnpm --filter @somnus/edge-api generate:openapi   # writes schemas/openapi/edge-api.json
```

## Docker

```bash
docker build -t somnus-edge-api:dev -f services/somnus-edge-api/Dockerfile .
```

Multi-stage, non-root `somnus` user, `node:24-alpine`.

The `geoip` stage downloads DB-IP's free "IP to City Lite" database
(`scripts/fetch-geoip.mjs`: this month's file, or last month's early in a month)
and the runtime image holds it at `/app/geoip/dbip-city-lite.mmdb` (about 125 MB).
Licence CC BY 4.0: wherever the place is used, the app credits "IP Geolocation by
DB-IP" with a link to https://db-ip.com. The build fails if no file downloads.

### The place of an interview (ADR 0033)

When an interview starts, `PlaceResolver` reads the client IP (Fastify
`trustProxy`) in the local database and forwards only codes to Morpheo as
`X-Somnus-Place`: `ES-CT` (Spain by community, matched from DB-IP's English
name), `FR` (any other country), or `--` (not placed). The IP is never sent,
logged or stored. The database loads on the first interview of an instance, not
at boot.

### Mi Sueño (ADR 0034, 0035, 0036)

`src/modules/mi-sueno` proxies three routes to the private wellness service and
adds no logic of its own. The three Mi Sueño variables are read outside
`EdgeConfigSchema` on purpose: a bad value turns Mi Sueño off, it never stops
the edge. Mi Sueño is on only when the URL, the audience and a non-empty list
are all valid.

Every route runs the same gates, in this order:

1. Mi Sueño off: 404, the same answer as a route that does not exist.
2. No session: 401.
3. The person is the Somnus user id the session resolves to through identity.
   An id that is not a lowercase UUIDv7, or is not listed: 404, and wellness is
   never called. The first case also writes one error line that holds no id or
   person, so a listed tester who gets 404 can be diagnosed; the second, the
   normal case for everyone else, logs nothing.
4. `wellness_data_processing` not granted (identity's consent check, on every
   request): 412 `CONSENT_REQUIRED`.

Only then does the edge call wellness. It sends an OIDC token for
`WELLNESS_AUDIENCE` and `x-somnus-actor-id` from step 3, and nothing the client
sent. Wellness errors are mapped like this:

| Wellness answers | The client gets |
|---|---|
| 400 | 400 `VALIDATION_FAILED` |
| 404 | 404 `NOT_FOUND` |
| 401 | 502 `UPSTREAM_UNAVAILABLE` (the edge's fault, never a sign-out) |
| 5xx, timeout, or a body outside the contract | 502 `UPSTREAM_UNAVAILABLE` |

No wellness message or detail is ever passed on. Each request logs one line,
`mi-sueno request`, with the route, the status, the latency and the request id,
and nothing else. The request debug line drops the query string of these routes.
The global rate limit applies without its headers, so the gates' 404 is exactly
the 404 of an unknown route. The module and the Morpheo side of
the edge do not import each other (`test/unit/mi-sueno-d1-wall.arch.test.ts`).

`POST /v1/mi-sueno/device-status` is the one anonymous Mi Sueño route: a
device whose session ended asks whether it still exists. While Mi Sueño is off
it answers the 404 of an unknown route; when on, it is limited to 30 requests
per 10 minutes per IP (without rate-limit headers), has no CSRF check (there
is no session) and sends wellness no person: no `x-somnus-actor-id`, nothing
of the client's headers. Wellness errors map as in the table above.

Account deletion (`DELETE /v1/me`) has one Mi Sueño step (ADR 0035 §6,
owner decision C12). It runs only when Mi Sueño is on and the session's
person is on the test list, with the same id check as the routes. It checks
no consent. It runs after every other erasure and right before the identity
account. Any wellness failure is 502 `UPSTREAM_UNAVAILABLE`, and the deletion
stops before the identity account, so the person can try again. For every
other account the step calls nothing, and the deletion is exactly what it was
before. The step reaches `me` through the neutral `ACCOUNT_ERASURE_STEP`
token (`src/common/account-erasure.ts`), so `me` does not import Mi Sueño.

## Build plan

Implements build plan §20 Phase 8 — Checkpoint 8.1 (sessions and
hardening) and Checkpoint 8.2 (composition: internal OIDC clients via
`@somnus/cloud-run-client`, `/v1/me`, consent proxying, downstream
error normalization, and the `no-tidb.arch` test proving this service
holds no database connection).

## Morpheo invitations and user management

Morpheo invitations (ADR 0021): `/admin/v1/platform-invitations` supports list/create/revoke behind `admin_users_invite` and the normal admin audit interceptor. `/v1/platform-invitation/lookup` and `/accept` require a session and CSRF. The verified session supplies email/UID, and the email callback is fixed by server configuration. `emailQueued` describes queue acceptance, not inbox delivery. The existing worker invitation template is reused with Morpheo as the non-clinical destination.
