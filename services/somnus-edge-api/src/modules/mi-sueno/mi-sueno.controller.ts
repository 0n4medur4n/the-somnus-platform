import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { RouteConfig } from "@nestjs/platform-fastify";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import {
  type MiSuenoConfigResponse,
  MiSuenoStateQuerySchema,
  type MiSuenoStateResponse,
  MiSuenoSyncRequestSchema,
  type MiSuenoSyncResponse,
} from "@somnus/api-contracts";
import { createZodDto } from "nestjs-zod";
import { correlationOf } from "../../common/composition.util.js";
import { CorrelationId } from "../../common/interceptors/correlation-id.decorator.js";
import { SessionGuard } from "../sessions/session.guard.js";
import { MiSuenoAccessGuard, MiSuenoActorId, MiSuenoEnabledGuard } from "./mi-sueno.gates.js";
import { MiSuenoProxyService } from "./mi-sueno.service.js";
import { MiSuenoLogInterceptor } from "./mi-sueno-log.interceptor.js";

/** Validated at the edge with the contracts schemas before anything is proxied. */
class MiSuenoStateQueryDto extends createZodDto(MiSuenoStateQuerySchema) {}
class MiSuenoSyncRequestDto extends createZodDto(MiSuenoSyncRequestSchema) {}

export const NO_RATE_LIMIT_HEADERS = {
  "x-ratelimit-limit": false,
  "x-ratelimit-remaining": false,
  "x-ratelimit-reset": false,
} as const;

/**
 * The global rate limit (same max and window, from the plugin's global
 * settings), without its headers. A route that does not exist sends none, and
 * while Mi Sueño is off, or the person is not listed, these routes must answer
 * exactly like a route that does not exist (ADR 0034 §8). Over the limit they
 * still answer 429, like every rate-limited route.
 */
const MI_SUENO_RATE_LIMIT = {
  rateLimit: {
    addHeaders: { ...NO_RATE_LIMIT_HEADERS, "retry-after": true },
    addHeadersOnExceeding: NO_RATE_LIMIT_HEADERS,
  },
};

/**
 * Mi Sueño (ADR 0034, B2). The gates run in this order on every route:
 * Mi Sueño on (404), the session (401), the test-account list (404), the
 * consent purpose (412); only then is anything proxied. The write route is
 * CSRF-protected by the global preHandler (bootstrap/harden.ts), like every
 * other state-changing route, and the global rate limit applies (headers aside).
 */
@ApiTags("mi-sueno")
@Controller({ path: "v1/mi-sueno" })
@UseGuards(MiSuenoEnabledGuard, SessionGuard, MiSuenoAccessGuard)
@UseInterceptors(MiSuenoLogInterceptor)
export class MiSuenoController {
  constructor(private readonly proxy: MiSuenoProxyService) {}

  @Get("config")
  @RouteConfig(MI_SUENO_RATE_LIMIT)
  @ApiOperation({ summary: "Answers only when Mi Sueño is on for the signed-in person." })
  config(): MiSuenoConfigResponse {
    return { enabled: true };
  }

  @Get("state")
  @RouteConfig(MI_SUENO_RATE_LIMIT)
  @ApiOperation({ summary: "The asking device's high-water mark, for the signed-in person." })
  state(
    @MiSuenoActorId() actorId: string,
    @Query() query: MiSuenoStateQueryDto,
    @CorrelationId() correlationId?: string,
  ): Promise<MiSuenoStateResponse> {
    return this.proxy.state(actorId, query.deviceId, correlationOf(correlationId));
  }

  @Post("sync")
  @RouteConfig(MI_SUENO_RATE_LIMIT)
  @HttpCode(200)
  @ApiOperation({ summary: "The one Mi Sueño write route: a device's items, in device order." })
  sync(
    @MiSuenoActorId() actorId: string,
    @Body() body: MiSuenoSyncRequestDto,
    @CorrelationId() correlationId?: string,
  ): Promise<MiSuenoSyncResponse> {
    return this.proxy.sync(actorId, body, correlationOf(correlationId));
  }
}
