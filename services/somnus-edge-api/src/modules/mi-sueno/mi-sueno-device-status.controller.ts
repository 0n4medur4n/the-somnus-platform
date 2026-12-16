import { Body, Controller, HttpCode, Post, UseGuards, UseInterceptors } from "@nestjs/common";
import { RouteConfig } from "@nestjs/platform-fastify";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import {
  MiSuenoDeviceStatusRequestSchema,
  type MiSuenoDeviceStatusResponse,
} from "@somnus/api-contracts";
import { createZodDto } from "nestjs-zod";
import { correlationOf } from "../../common/composition.util.js";
import { CorrelationId } from "../../common/interceptors/correlation-id.decorator.js";
import { NO_RATE_LIMIT_HEADERS } from "./mi-sueno.controller.js";
import { MiSuenoEnabledGuard } from "./mi-sueno.gates.js";
import { MiSuenoProxyService } from "./mi-sueno.service.js";
import { MiSuenoLogInterceptor } from "./mi-sueno-log.interceptor.js";

class MiSuenoDeviceStatusRequestDto extends createZodDto(MiSuenoDeviceStatusRequestSchema) {}

/**
 * 30 requests per 10 minutes per IP, the value the anonymous funnel POST uses
 * (owner decision, 2026-12-16): every call wakes the wellness service and reads
 * its database, and a device asks only after a 401. No rate-limit headers, so
 * that while Mi Sueño is off this route answers exactly like one that does not
 * exist (see `mi-sueno.controller.ts`).
 */
const DEVICE_STATUS_RATE_LIMIT = {
  rateLimit: {
    max: 30,
    timeWindow: 10 * 60_000,
    addHeaders: { ...NO_RATE_LIMIT_HEADERS, "retry-after": true },
    addHeadersOnExceeding: NO_RATE_LIMIT_HEADERS,
  },
};

/**
 * `POST /v1/mi-sueno/device-status` (ADR 0035 §6, test 11): a device whose
 * session ended with a 401 asks, anonymously, whether it still exists, and
 * wipes its Mi Sueño data when told `unknown`.
 *
 * Gates: Mi Sueño on (404 like an unknown route), then this route's rate limit.
 * There is no session, so there is no list and no consent gate, and no CSRF
 * (nothing rides a cookie; `isCsrfExempt`). A session cookie, if sent, is
 * ignored: the call names no person.
 */
@ApiTags("mi-sueno")
@Controller({ path: "v1/mi-sueno" })
@UseGuards(MiSuenoEnabledGuard)
@UseInterceptors(MiSuenoLogInterceptor)
export class MiSuenoDeviceStatusController {
  constructor(private readonly proxy: MiSuenoProxyService) {}

  @Post("device-status")
  @RouteConfig(DEVICE_STATUS_RATE_LIMIT)
  @HttpCode(200)
  @ApiOperation({ summary: "Anonymous: whether this device still exists (known or unknown)." })
  deviceStatus(
    @Body() body: MiSuenoDeviceStatusRequestDto,
    @CorrelationId() correlationId?: string,
  ): Promise<MiSuenoDeviceStatusResponse> {
    return this.proxy.deviceStatus(body, correlationOf(correlationId));
  }
}
