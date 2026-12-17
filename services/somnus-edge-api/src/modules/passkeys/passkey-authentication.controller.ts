import { Body, Controller, HttpCode, Post, Req, Res } from "@nestjs/common";
import { RouteConfig } from "@nestjs/platform-fastify";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import type { SessionResponse } from "@somnus/api-contracts";
import type { FastifyReply, FastifyRequest } from "fastify";
import { csrfTokenFor } from "../../bootstrap/csrf-token.js";
import { CorrelationId } from "../../common/interceptors/correlation-id.decorator.js";
import { type EdgeConfig, loadEdgeConfig } from "../../config/edge-config.js";
import { sessionCookieOptions } from "../sessions/session-cookie.js";
import { PasskeyAuthenticationService } from "./passkey-authentication.service.js";
import {
  PASSKEY_BODY_LIMIT_BYTES,
  PASSKEY_IP_LIMIT,
  PASSKEY_LIMIT_WINDOW_MS,
} from "./passkey-policy.js";

/**
 * Passkey sign-in, before any session exists. CSRF is exempt because there
 * is no cookie yet. The cookie is set only after identity has confirmed the
 * assertion and the session document has been written.
 */
@ApiTags("passkeys")
@Controller({ path: "v1/passkeys" })
export class PasskeyAuthenticationController {
  private readonly config: EdgeConfig = loadEdgeConfig(process.env);

  constructor(private readonly passkeys: PasskeyAuthenticationService) {}

  @Post("authentication/options")
  @HttpCode(200)
  @RouteConfig({
    bodyLimit: PASSKEY_BODY_LIMIT_BYTES,
    rateLimit: { max: PASSKEY_IP_LIMIT, timeWindow: PASSKEY_LIMIT_WINDOW_MS },
  })
  @ApiOperation({ summary: "Options for signing in to the console with a passkey." })
  options(
    @Req() request: FastifyRequest,
    @CorrelationId() correlationId?: string,
  ): Promise<Record<string, unknown>> {
    return this.passkeys.options(request.headers.origin, request.ip, correlationId);
  }

  @Post("authentication")
  @HttpCode(201)
  @RouteConfig({
    bodyLimit: PASSKEY_BODY_LIMIT_BYTES,
    rateLimit: { max: PASSKEY_IP_LIMIT, timeWindow: PASSKEY_LIMIT_WINDOW_MS },
  })
  @ApiOperation({ summary: "Sign in to the console with a passkey and open a session." })
  async authenticate(
    @Body() body: unknown,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @CorrelationId() correlationId?: string,
  ): Promise<SessionResponse> {
    const session = await this.passkeys.authenticate(
      request.headers.origin,
      body,
      request.ip,
      correlationId,
    );
    reply.setCookie(
      this.config.SESSION_COOKIE_NAME,
      session.sessionId,
      sessionCookieOptions(this.config, session),
    );
    reply.header("cache-control", "no-store");
    return {
      firebaseUid: session.firebaseUid,
      email: session.email,
      expiresAt: session.expiresAt.toISOString(),
      csrfToken: csrfTokenFor(session.sessionId, this.config.COOKIE_SECRET),
    };
  }
}
