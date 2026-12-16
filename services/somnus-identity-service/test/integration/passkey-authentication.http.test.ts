import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import type { EventEnvelope, UUIDv7 } from "@somnus/api-contracts";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { ACTOR_ID_HEADER } from "../../src/common/decorators/current-actor.decorator.js";
import { PasskeyCredentialsRepository } from "../../src/infrastructure/db/repositories/passkey-credentials.repository.js";
import { UsersRepository } from "../../src/infrastructure/db/repositories/users.repository.js";
import { passkeyChallenges } from "../../src/infrastructure/db/schema/index.js";
import {
  type EventPublisher,
  IDENTITY_EVENT_PUBLISHER,
} from "../../src/infrastructure/events/event-publisher.js";
import { PASSKEY_EVENTS } from "../../src/modules/passkeys/passkey-webauthn.service.js";
import {
  authenticationResponse,
  createSoftwareAuthenticator,
  registrationResponse,
} from "../support/webauthn-authenticator.js";
import { getTestDb, resetTables } from "./db-test-helper.js";

const ORIGIN = "https://console.thesomnus.com";
const RP_ID = "console.thesomnus.com";

/**
 * The internal authentication routes are a thin wrapper. Ceremony failures
 * stay `{ ok: false }` with no account and no assertion in the body. The
 * negative cases are the ones notes 13 names for a sign-in.
 */
describe("passkey authentication routes", () => {
  let app: NestFastifyApplication;
  let server: FastifyInstance;
  const db = getTestDb();
  const users = new UsersRepository(db);
  const credentials = new PasskeyCredentialsRepository(db);
  const published: EventEnvelope[] = [];
  const capturingPublisher: EventPublisher = {
    publish: async (event) => {
      published.push(event);
    },
  };

  beforeAll(async () => {
    process.env["WEBAUTHN_RP_ID"] = RP_ID;
    process.env["WEBAUTHN_ORIGIN"] = ORIGIN;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(IDENTITY_EVENT_PUBLISHER)
      .useValue(capturingPublisher)
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    server = app.getHttpAdapter().getInstance();
  });

  afterAll(async () => {
    await app.close();
    delete process.env["WEBAUTHN_RP_ID"];
    delete process.env["WEBAUTHN_ORIGIN"];
  });

  beforeEach(async () => {
    await resetTables();
    published.splice(0, published.length);
  });

  async function post(url: string, payload: unknown, actorId?: string) {
    const res = await server.inject({
      method: "POST",
      url,
      headers: {
        "content-type": "application/json",
        ...(actorId ? { [ACTOR_ID_HEADER]: actorId } : {}),
      },
      payload: JSON.stringify(payload),
    });
    return { statusCode: res.statusCode, body: res.json() as Record<string, unknown> };
  }

  async function person(email: string, firebaseUid = `firebase-${email}`) {
    const userId = await users.create({ email });
    await users.linkIdentity({ userId, providerUserId: firebaseUid });
    return { userId, firebaseUid, email };
  }

  async function register(userId: UUIDv7) {
    const options = await post("/internal/v1/passkeys/registration/options", {}, userId);
    expect(options.body["ok"]).toBe(true);
    const creation = options.body["options"] as {
      challenge: string;
      user: { id: string };
    };
    const authenticator = createSoftwareAuthenticator(Buffer.from(creation.user.id, "base64url"));
    const registered = await post(
      "/internal/v1/passkeys/registration",
      {
        ...registrationResponse(authenticator, {
          origin: ORIGIN,
          rpId: RP_ID,
          challenge: creation.challenge,
        }),
        userId: "01900000-0000-7000-8000-000000000099",
        email: "someone-else@example.com",
      },
      userId,
    );
    expect(registered.body).toEqual({ ok: true });
    return authenticator;
  }

  async function authenticationOptions() {
    const options = await post("/internal/v1/passkeys/authentication/options", {
      email: "hidden@example.com",
      userId: "01900000-0000-7000-8000-000000000099",
    });
    expect(options.statusCode).toBe(200);
    expect(options.body["ok"]).toBe(true);
    const webauthn = options.body["options"] as Record<string, unknown>;
    expect(webauthn["allowCredentials"]).toBeUndefined();
    expect(JSON.stringify(webauthn).includes("@")).toBe(false);
    return webauthn["challenge"] as string;
  }

  async function sign(
    authenticator: SoftwareAuthenticator,
    signCount: number,
    shape: Parameters<typeof authenticationResponse>[1] = {
      origin: ORIGIN,
      rpId: RP_ID,
      challenge: "",
    },
    extra: Record<string, unknown> = {},
  ) {
    const challenge = shape.challenge || (await authenticationOptions());
    const assertion = authenticationResponse(authenticator, { ...shape, challenge, signCount });
    return post("/internal/v1/passkeys/authentication", { ...assertion, ...extra });
  }

  it("returns discoverable options and no credential list", async () => {
    const owner = await person("listed@example.com");
    await register(owner.userId);
    const challenge = await authenticationOptions();
    expect(challenge.length).toBeGreaterThan(0);
  });

  it("activates a pending credential on the first sign-in and not on the second", async () => {
    const owner = await person("norole@example.com", "firebase-norole");
    const authenticator = await register(owner.userId);
    const pending = await credentials.findByCredentialId(authenticator.credentialId);
    expect(pending?.activatedAt).toBeNull();

    const first = await sign(
      authenticator,
      1,
      { origin: ORIGIN, rpId: RP_ID, challenge: "" },
      {
        userId: "01900000-0000-7000-8000-000000000099",
        email: "other@example.com",
        firebaseUid: "other-firebase",
      },
    );
    expect(first.statusCode).toBe(200);
    expect(first.body).toEqual({
      ok: true,
      userId: owner.userId,
      firebaseUid: "firebase-norole",
      credentialId: authenticator.credentialId.toString("base64url"),
      activated: true,
    });
    expect(
      published.some(
        (event) => event.eventType === PASSKEY_EVENTS.used && event.data["activated"] === true,
      ),
    ).toBe(true);
    const active = await credentials.findByCredentialId(authenticator.credentialId);
    const activatedAt = active?.activatedAt?.getTime();
    expect(activatedAt).toEqual(expect.any(Number));

    const second = await sign(authenticator, 2);
    expect(second.body["ok"]).toBe(true);
    expect(second.body["activated"]).toBe(false);
    expect(
      (await credentials.findByCredentialId(authenticator.credentialId))?.activatedAt?.getTime(),
    ).toBe(activatedAt);
  });

  it("refuses a wrong origin, a wrong rpId, a reused challenge and an expired challenge", async () => {
    const owner = await person("negative@example.com");
    const authenticator = await register(owner.userId);
    await sign(authenticator, 1);

    const wrongOrigin = await sign(authenticator, 2, {
      origin: "https://console.thesomnus.com.example",
      rpId: RP_ID,
      challenge: "",
    });
    expect(wrongOrigin.body).toEqual({ ok: false });

    const wrongRp = await sign(authenticator, 2, {
      origin: ORIGIN,
      rpId: "example.com",
      challenge: "",
    });
    expect(wrongRp.body).toEqual({ ok: false });

    const challenge = await authenticationOptions();
    const once = authenticationResponse(authenticator, {
      origin: ORIGIN,
      rpId: RP_ID,
      challenge,
      signCount: 2,
    });
    expect((await post("/internal/v1/passkeys/authentication", once)).body["ok"]).toBe(true);
    expect((await post("/internal/v1/passkeys/authentication", once)).body).toEqual({ ok: false });

    const fresh = await authenticationOptions();
    await db
      .update(passkeyChallenges)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(passkeyChallenges.purpose, "authentication"));
    const expired = authenticationResponse(authenticator, {
      origin: ORIGIN,
      rpId: RP_ID,
      challenge: fresh,
      signCount: 3,
    });
    expect((await post("/internal/v1/passkeys/authentication", expired)).body).toEqual({
      ok: false,
    });
  });

  it("refuses user verification false, crossOrigin, an unknown credential, a revoked one and a locked one", async () => {
    const owner = await person("locked@example.com");
    const authenticator = await register(owner.userId);
    await sign(authenticator, 1);

    expect(
      (
        await sign(authenticator, 2, {
          origin: ORIGIN,
          rpId: RP_ID,
          challenge: "",
          userVerified: false,
        })
      ).body,
    ).toEqual({ ok: false });
    expect(
      (
        await sign(authenticator, 2, {
          origin: ORIGIN,
          rpId: RP_ID,
          challenge: "",
          crossOrigin: true,
        })
      ).body,
    ).toEqual({ ok: false });

    const stranger = createSoftwareAuthenticator(authenticator.handle);
    expect((await sign(stranger, 1)).body).toEqual({ ok: false });

    await credentials.revoke({ userId: owner.userId }, authenticator.credentialId, new Date());
    expect((await sign(authenticator, 2)).body).toEqual({ ok: false });
  });

  it("locks a credential whose sign count does not increase and then refuses it", async () => {
    const owner = await person("counter@example.com");
    const authenticator = await register(owner.userId);
    expect((await sign(authenticator, 5)).body["ok"]).toBe(true);
    expect((await sign(authenticator, 5)).body).toEqual({ ok: false });
    expect(
      (await credentials.findByCredentialId(authenticator.credentialId))?.lockedAt,
    ).not.toBeNull();
    expect((await sign(authenticator, 6)).body).toEqual({ ok: false });
  });

  it("gives a suspended account and a deleted account no success", async () => {
    const suspended = await person("suspended@example.com");
    const suspendedKey = await register(suspended.userId);
    await sign(suspendedKey, 1);
    await users.setStatus(suspended.userId, "suspended");
    expect((await sign(suspendedKey, 2)).body).toEqual({ ok: false });

    const deleted = await person("deleted@example.com");
    const deletedKey = await register(deleted.userId);
    await users.setStatus(deleted.userId, "deleted");
    expect((await sign(deletedKey, 1)).body).toEqual({ ok: false });
  });

  it("ignores an actor header that names someone else", async () => {
    const owner = await person("owner@example.com", "firebase-owner");
    const other = await person("other@example.com", "firebase-other");
    const authenticator = await register(owner.userId);
    const challenge = await authenticationOptions();
    const assertion = authenticationResponse(authenticator, {
      origin: ORIGIN,
      rpId: RP_ID,
      challenge,
      signCount: 1,
    });
    const result = await post("/internal/v1/passkeys/authentication", assertion, other.userId);
    expect(result.body["userId"]).toBe(owner.userId);
    expect(result.body["firebaseUid"]).toBe("firebase-owner");
  });
});
