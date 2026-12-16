import { Body, Controller, HttpCode, Post } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import type { UUIDv7 } from "@somnus/api-contracts";
import { CurrentActorId } from "../../common/decorators/current-actor.decorator.js";
import { CorrelationId } from "../../common/interceptors/correlation-id.decorator.js";
import { PasskeyWebAuthnService } from "./passkey-webauthn.service.js";

/**
 * Internal ceremony for edge-api. There is no public route on this service.
 * Registration takes the actor id from the header edge set from the session.
 * `kind` is fixed to `first`: a second passkey needs step-up, which is not
 * this task. Authentication has no session yet, so it ignores that header
 * and any account named in the body. Every failure, including a missing
 * WebAuthn configuration, is `{ ok: false }`.
 */
@ApiTags("passkeys")
@Controller({ path: "internal/v1/passkeys" })
export class PasskeyCeremonyController {
  constructor(private readonly passkeys: PasskeyWebAuthnService) {}

  @Post("registration/options")
  @HttpCode(200)
  @ApiOperation({ summary: "Registration options for this actor's first console passkey." })
  async options(
    @CurrentActorId() actorId: string,
    @CorrelationId() correlationId?: string,
  ): Promise<{ ok: false } | { ok: true; options: unknown }> {
    return this.finish(async () => {
      const result = await this.passkeys.registrationOptions(
        actorId as UUIDv7,
        idOf(correlationId),
        {
          kind: "first",
        },
      );
      return result.ok ? { ok: true, options: result.options } : { ok: false };
    });
  }

  @Post("authentication/options")
  @HttpCode(200)
  @ApiOperation({
    summary: "Discoverable authentication options. No account is named and none is listed.",
  })
  async authenticationOptions(
    @CorrelationId() correlationId?: string,
  ): Promise<{ ok: false } | { ok: true; options: unknown }> {
    return this.finish(async () => {
      const result = await this.passkeys.authenticationOptions(idOf(correlationId));
      if (!result.ok) return { ok: false };
      return { ok: true, options: withoutAllowCredentials(result.options) };
    });
  }

  @Post("authentication")
  @HttpCode(200)
  @ApiOperation({
    summary: "Verify a passkey assertion and return the account it proved.",
  })
  async authenticate(
    @Body() body: unknown,
    @CorrelationId() correlationId?: string,
  ): Promise<
    | { ok: false }
    | {
        ok: true;
        userId: string;
        firebaseUid: string;
        credentialId: string;
        activated: boolean;
      }
  > {
    return this.finish(async () => {
      const result = await this.passkeys.verifyAuthentication(
        credentialOf(body),
        idOf(correlationId),
      );
      if (!result.ok) return { ok: false };
      return {
        ok: true,
        userId: result.userId,
        firebaseUid: result.firebaseUid,
        credentialId: result.credentialId,
        activated: result.activated,
      };
    });
  }

  @Post("registration")
  @HttpCode(200)
  @ApiOperation({ summary: "Verify this actor's first console passkey registration." })
  async verify(
    @CurrentActorId() actorId: string,
    @Body() body: unknown,
    @CorrelationId() correlationId?: string,
  ): Promise<{ ok: boolean }> {
    return this.finish(async () => {
      const result = await this.passkeys.verifyRegistration(
        actorId as UUIDv7,
        credentialOf(body),
        idOf(correlationId),
        { kind: "first" },
      );
      return { ok: result.ok };
    });
  }

  private async finish<T>(work: () => Promise<T>): Promise<T | { ok: false }> {
    try {
      return await work();
    } catch {
      return { ok: false };
    }
  }
}

function idOf(value: string | undefined): string {
  return value && value.length > 0 && value.length <= 64 ? value : "passkey";
}

/** The ceremony object. An account named in the body is ignored. */
function credentialOf(body: unknown): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const {
    userId: _userId,
    email: _email,
    firebaseUid: _firebaseUid,
    kind: _kind,
    authorization: _authorization,
    activated: _activated,
    ...rest
  } = body as Record<string, unknown>;
  return rest;
}

/**
 * Authentication is discoverable. A list of credential ids would say which
 * account the server expected, so it never leaves this service.
 */
function withoutAllowCredentials(options: unknown): unknown {
  if (!options || typeof options !== "object" || Array.isArray(options)) return options;
  const { allowCredentials: _allowCredentials, ...rest } = options as Record<string, unknown>;
  return rest;
}
