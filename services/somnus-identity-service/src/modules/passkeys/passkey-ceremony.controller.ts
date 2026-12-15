import { Body, Controller, HttpCode, Post } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import type { UUIDv7 } from "@somnus/api-contracts";
import { CurrentActorId } from "../../common/decorators/current-actor.decorator.js";
import { CorrelationId } from "../../common/interceptors/correlation-id.decorator.js";
import { PasskeyWebAuthnService } from "./passkey-webauthn.service.js";

/**
 * Internal ceremony for edge-api. There is no public route on this service.
 * The actor id is the header edge set from the session. `kind` is fixed to
 * `first`: a second passkey needs step-up, which is not this task.
 * Every failure, including a missing WebAuthn configuration, is `{ ok: false }`.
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

/** The ceremony object. A user id or a kind in the body is ignored. */
function credentialOf(body: unknown): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const {
    userId: _userId,
    kind: _kind,
    authorization: _authorization,
    ...rest
  } = body as Record<string, unknown>;
  return rest;
}
