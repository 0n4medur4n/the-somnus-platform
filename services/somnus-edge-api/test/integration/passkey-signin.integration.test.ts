import { randomBytes } from "node:crypto";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import type { FastifyInstance } from "fastify";
import type { Timestamp } from "firebase-admin/firestore";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { applyHardening } from "../../src/bootstrap/harden.js";
import { loadEdgeConfig, PRODUCTION_CONSOLE_ORIGIN } from "../../src/config/edge-config.js";
import { FirebaseService } from "../../src/infrastructure/firebase/firebase.service.js";
import { IDENTITY_CLIENT } from "../../src/infrastructure/internal-clients/internal-clients.module.js";
import { PASSKEY_AMR } from "../../src/modules/sessions/classify-session.js";
import { CONSOLE_ABSOLUTE_MS } from "../../src/modules/sessions/session.service.js";
import { clearFirestoreEmulator } from "../support/emulator.js";
import { makeFakeIdentityClient } from "../support/fake-identity.js";

const USER = "018f0000-0000-7000-8000-000000000abc";
const CONSOLE = PRODUCTION_CONSOLE_ORIGIN;

const KEYS = [
  "NODE_ENV",
  "COOKIE_SECRET",
  "COOKIE_SECURE",
  "COOKIE_SAMESITE",
  "COOKIE_DOMAIN",
] as const;

function setCookies(headers: Record<string, unknown>): string[] {
  const value = headers["set-cookie"];
  if (value === undefined) return [];
  return Array.isArray(value) ? value.map(String) : [String(value)];
}

describe("passkey sign-in over HTTP", () => {
  const saved = new Map<string, string | undefined>();
  let app: NestFastifyApplication;
  let server: FastifyInstance;
  const secret = randomBytes(24).toString("base64url");

  beforeAll(async () => {
    for (const key of KEYS) saved.set(key, process.env[key]);
    process.env["NODE_ENV"] = "production";
    process.env["COOKIE_SECRET"] = secret;
    process.env["COOKIE_SECURE"] = "true";
    process.env["COOKIE_SAMESITE"] = "lax";
    delete process.env["COOKIE_DOMAIN"];

    const identity = makeFakeIdentityClient((req) => {
      if (req.path.endsWith("/authentication/options")) {
        return {
          status: 200,
          body: {
            ok: true,
            options: {
              challenge: "challenge-value",
              rpId: "console.thesomnus.com",
              allowCredentials: [{ id: "hidden-credential" }],
            },
          },
        };
      }
      if (req.path.endsWith("/authentication")) {
        const body = JSON.parse(req.body ?? "{}") as { fail?: boolean };
        if (body.fail === true) return { status: 200, body: { ok: false } };
        return {
          status: 200,
          body: {
            ok: true,
            userId: USER,
            firebaseUid: "firebase-from-identity",
            credentialId: "cred-from-identity",
            activated: true,
          },
        };
      }
      if (req.path.endsWith("/users/resolve")) {
        return {
          status: 200,
          body: {
            userId: USER,
            email: "person@example.com",
            locale: "es",
            status: "active",
          },
        };
      }
      return { status: 404, body: {} };
    });

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(IDENTITY_CLIENT)
      .useValue(identity.client)
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter({ bodyLimit: loadEdgeConfig(process.env).BODY_LIMIT_BYTES }),
    );
    await applyHardening(app, loadEdgeConfig(process.env));
    await app.init();
    server = app.getHttpAdapter().getInstance();
    await server.ready();
  });

  afterAll(async () => {
    await app.close();
    for (const key of KEYS) {
      const before = saved.get(key);
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    }
  });

  beforeEach(async () => {
    await clearFirestoreEmulator();
  });

  it("sets a console cookie only after a confirmed assertion", async () => {
    const forged = [
      "https://console.thesomnus.com.example",
      "https://evil.example/console.thesomnus.com",
      "http://console.thesomnus.com",
      "https://console.thesomnus.com:443",
      "https://console.thesomnus.com.",
      "https://Console.thesomnus.com",
    ];
    for (const origin of forged) {
      const refused = await server.inject({
        method: "POST",
        url: "/v1/passkeys/authentication",
        headers: { origin, "content-type": "application/json" },
        payload: { id: "assertion", email: "browser@example.com" },
      });
      expect(refused.statusCode, origin).toBe(400);
      expect(refused.json()).toMatchObject({
        error: {
          code: "VALIDATION_FAILED",
          message: "The request was invalid.",
          details: {},
        },
      });
      expect(JSON.stringify(refused.json())).not.toContain(origin);
      expect(JSON.stringify(refused.json())).not.toContain("browser@example.com");
      expect(setCookies(refused.headers)).toEqual([]);
    }

    const options = await server.inject({
      method: "POST",
      url: "/v1/passkeys/authentication/options",
      headers: { origin: CONSOLE, "content-type": "application/json" },
      payload: {},
    });
    expect(options.statusCode).toBe(200);
    expect(JSON.stringify(options.json())).not.toContain("hidden-credential");
    expect(options.json()).toMatchObject({ challenge: "challenge-value" });

    const before = Date.now();
    const signedIn = await server.inject({
      method: "POST",
      url: "/v1/passkeys/authentication",
      headers: { origin: CONSOLE, "content-type": "application/json" },
      payload: { id: "assertion", email: "browser@example.com", fail: false },
    });
    expect(signedIn.statusCode).toBe(201);
    const body = signedIn.json();
    expect(body.email).toBe("person@example.com");
    expect(body.firebaseUid).toBe("firebase-from-identity");
    expect(body.csrfToken).toEqual(expect.any(String));
    expect(body).not.toHaveProperty("passkeyCredentialId");
    expect(body).not.toHaveProperty("credentialId");
    const cookies = setCookies(signedIn.headers);
    expect(cookies).toHaveLength(1);
    const cookie = cookies[0] ?? "";
    expect(cookie).toMatch(/;\s*HttpOnly/i);
    expect(cookie).toMatch(/;\s*Secure/i);
    expect(cookie).toMatch(/;\s*SameSite=Strict/i);
    expect(cookie).toMatch(/;\s*Path=\/(;|$)/i);
    expect(cookie).toMatch(/;\s*Max-Age=36000/);
    expect(cookie).not.toMatch(/Domain=/i);
    const raw = decodeURIComponent((cookie.split(";")[0] ?? "").slice("__session=".length));
    const sessionId = raw.slice(0, raw.lastIndexOf("."));
    expect(sessionId.length).toBeGreaterThan(0);
    const firebase = app.get(FirebaseService);
    const stored = await firebase.firestore
      .collection("sessions")
      .doc(sessionId ?? "")
      .get();
    const data = stored.data() ?? {};
    expect(data["client"]).toBe("console");
    expect(data["amr"]).toEqual([PASSKEY_AMR]);
    expect(data["stepUpAt"]).toBeNull();
    expect(data["passkeyCredentialId"]).toBe("cred-from-identity");
    expect(data["email"]).toBe("person@example.com");
    expect(data["somnusUserId"]).toBe(USER);
    const authTime = (data["authTime"] as Timestamp).toDate().getTime();
    expect(authTime).toBeGreaterThanOrEqual(before);
    expect((data["expiresAt"] as Timestamp).toDate().getTime()).toBe(
      authTime + CONSOLE_ABSOLUTE_MS,
    );

    const failed = await server.inject({
      method: "POST",
      url: "/v1/passkeys/authentication",
      headers: { origin: CONSOLE, "content-type": "application/json" },
      payload: { id: "assertion", fail: true },
    });
    expect(failed.statusCode).toBe(400);
    expect(setCookies(failed.headers)).toEqual([]);
  });

  it("refuses a body over 16 KB and does not set a cookie", async () => {
    const res = await server.inject({
      method: "POST",
      url: "/v1/passkeys/authentication",
      headers: { origin: CONSOLE, "content-type": "application/json" },
      payload: { pad: "a".repeat(16 * 1024) },
    });
    expect(res.statusCode).toBe(413);
    expect(setCookies(res.headers)).toEqual([]);
  });

  it("does not require a CSRF token, and registration still does", async () => {
    const signIn = await server.inject({
      method: "POST",
      url: "/v1/passkeys/authentication/options",
      headers: { origin: CONSOLE, "content-type": "application/json" },
      payload: {},
    });
    expect(signIn.statusCode).not.toBe(403);

    const registration = await server.inject({
      method: "POST",
      url: "/v1/passkeys/registration/options",
      headers: { origin: CONSOLE, "content-type": "application/json" },
      payload: {},
    });
    expect(registration.statusCode).toBe(403);
  });
});
