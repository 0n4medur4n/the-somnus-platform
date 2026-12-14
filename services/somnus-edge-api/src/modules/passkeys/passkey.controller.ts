import { Body, Controller, HttpCode, Post, Req, UseGuards } from "@nestjs/common";
import { RouteConfig } from "@nestjs/platform-fastify";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import type { FastifyRequest } from "fastify";
import { CorrelationId } from "../../common/interceptors/correlation-id.decorator.js";
import { CurrentSession } from "../sessions/current-session.decorator.js";
import { SessionGuard } from "../sessions/session.guard.js";
import type { SessionRecord } from "../sessions/session.service.js";
import { PasskeyRegistrationService } from "./passkey.service.js";
import {
  PASSKEY_BODY_LIMIT_BYTES,
  PASSKEY_IP_LIMIT,
  PASSKEY_LIMIT_WINDOW_MS,
} from "./passkey-policy.js";

/**
 * First console passkey. CSRF stays on: the caller already has a session.
 * A body over 16 KB is refused by the route. The same generic error covers
 * a missing WebAuthn configuration, which identity reports as `{ ok: false }`.
 */
@ApiTags("passkeys")
@Controller({ path: "v1/passkeys" })
@UseGuards(SessionGuard)
export class PasskeyController {
  constructor(private readonly passkeys: PasskeyRegistrationService) {}

  @Post("registration/options")
  @HttpCode(200)
  @RouteConfig({
    bodyLimit: PASSKEY_BODY_LIMIT_BYTES,
    rateLimit: { max: PASSKEY_IP_LIMIT, timeWindow: PASSKEY_LIMIT_WINDOW_MS },
  })
  @ApiOperation({ summary: "Options for registering the caller's first console passkey." })
  options(
    @CurrentSession() session: SessionRecord | undefined,
    @Req() request: FastifyRequest,
    @CorrelationId() correlationId?: string,
  ): Promise<unknown> {
    return this.passkeys.options(session, request.ip, correlationId);
  }

  @Post("registration")
  @HttpCode(200)
  @RouteConfig({
    bodyLimit: PASSKEY_BODY_LIMIT_BYTES,
    rateLimit: { max: PASSKEY_IP_LIMIT, timeWindow: PASSKEY_LIMIT_WINDOW_MS },
  })
  @ApiOperation({
    summary: "Store the caller's first console passkey. It stays pending until a sign-in.",
  })
  verify(
    @CurrentSession() session: SessionRecord | undefined,
    @Body() body: unknown,
    @Req() request: FastifyRequest,
    @CorrelationId() correlationId?: string,
  ): Promise<void> {
    return this.passkeys.verify(session, body, request.ip, correlationId);
  }
}
