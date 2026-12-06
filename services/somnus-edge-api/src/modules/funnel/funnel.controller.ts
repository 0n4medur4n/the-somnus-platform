import {
  Body,
  Controller,
  Get,
  HttpCode,
  Ip,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import { RouteConfig } from "@nestjs/platform-fastify";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import {
  DEFAULT_LOCALE,
  type FunnelConfigResponse,
  type FunnelDictationSession,
  type FunnelOwnSessions,
  type FunnelState,
  isSupportedLocale,
} from "@somnus/api-contracts";
import type { FastifyReply } from "fastify";
import { CorrelationId } from "../../common/interceptors/correlation-id.decorator.js";
import { PlaceResolver } from "../../infrastructure/geolocation/place-resolver.js";
import { CurrentSession } from "../sessions/current-session.decorator.js";
import { OptionalSessionGuard } from "../sessions/optional-session.guard.js";
import { SessionGuard } from "../sessions/session.guard.js";
import type { SessionRecord } from "../sessions/session.service.js";
import {
  FunnelAnswerDto,
  FunnelCreateDto,
  FunnelDictationDto,
  FunnelRewindDto,
} from "./funnel.dto.js";
import { FunnelProxyService } from "./funnel.service.js";

/** `?panel=1`: the app asks for the team panel (kept only for internal roles). */
const wantsPanel = (panel: string | undefined) => panel === "1" || panel === "true";

/**
 * The v2 interview (the embudo v0.2, ADR 0020). Open to everyone; a signed-in
 * person's interview is saved to them from the start. The engine in morpheo
 * serves each step; the app shows it and answers it.
 */
@ApiTags("funnel")
@Controller({ path: "v1/funnel" })
@UseGuards(OptionalSessionGuard)
export class FunnelController {
  constructor(
    private readonly funnel: FunnelProxyService,
    private readonly places: PlaceResolver,
  ) {}

  @Get("config")
  @ApiOperation({ summary: "Which assessment flow the app runs (v1 or v2)." })
  config(@CorrelationId() correlationId?: string): Promise<FunnelConfigResponse> {
    return this.funnel.config(correlationId);
  }

  @Post("sessions")
  @ApiOperation({ summary: "Start an interview (health-data consent); returns the first step." })
  create(
    @CurrentSession() session: SessionRecord | undefined,
    @Body() body: FunnelCreateDto,
    @Ip() ip: string | undefined,
    @Query("panel") panel?: string,
    @CorrelationId() correlationId?: string,
  ): Promise<FunnelState> {
    // The emergency numbers follow the place of the connection (ADR 0033): only
    // the codes go on to Morpheo; the IP stays here and is not kept.
    const place = this.places.resolve(ip);
    return this.funnel.create(session, body, wantsPanel(panel), correlationId, place);
  }

  @Get("sessions")
  @UseGuards(SessionGuard)
  @ApiOperation({ summary: "The signed-in person's own finished interviews, newest first." })
  listOwn(
    @CurrentSession() session: SessionRecord | undefined,
    @CorrelationId() correlationId?: string,
  ): Promise<FunnelOwnSessions> {
    return this.funnel.listOwn(session, correlationId);
  }

  @Get("sessions/:sessionId")
  @ApiOperation({ summary: "The interview as it stands: the step to show, or the result." })
  get(
    @CurrentSession() session: SessionRecord | undefined,
    @Param("sessionId") sessionId: string,
    @Query("panel") panel?: string,
    @CorrelationId() correlationId?: string,
  ): Promise<FunnelState> {
    return this.funnel.get(session, sessionId, wantsPanel(panel), correlationId);
  }

  @Post("sessions/:sessionId/answers")
  @ApiOperation({ summary: "Answer the step being served; returns the next step or the result." })
  answer(
    @CurrentSession() session: SessionRecord | undefined,
    @Param("sessionId") sessionId: string,
    @Body() body: FunnelAnswerDto,
    @Query("panel") panel?: string,
    @CorrelationId() correlationId?: string,
  ): Promise<FunnelState> {
    return this.funnel.answer(session, sessionId, body, wantsPanel(panel), correlationId);
  }

  @Post("sessions/:sessionId/dictation")
  @HttpCode(200)
  @RouteConfig({ rateLimit: { max: 30, timeWindow: 10 * 60_000 } })
  @ApiOperation({
    summary: "A one-minute pass to dictate the free-text step into AssemblyAI (EU).",
  })
  dictation(
    @CurrentSession() session: SessionRecord | undefined,
    @Param("sessionId") sessionId: string,
    @Body() body: FunnelDictationDto,
    @CorrelationId() correlationId?: string,
  ): Promise<FunnelDictationSession> {
    return this.funnel.dictation(session, sessionId, body, correlationId);
  }

  @Post("sessions/:sessionId/back")
  @ApiOperation({ summary: "Undo the last answer (the back button)." })
  back(
    @CurrentSession() session: SessionRecord | undefined,
    @Param("sessionId") sessionId: string,
    @Query("panel") panel?: string,
    @CorrelationId() correlationId?: string,
  ): Promise<FunnelState> {
    return this.funnel.back(session, sessionId, wantsPanel(panel), correlationId);
  }

  @Get("sessions/:sessionId/report.pdf")
  @UseGuards(SessionGuard)
  @ApiOperation({ summary: "The signed-in person's own v2 report, as a PDF (not stored)." })
  async reportPdf(
    @CurrentSession() session: SessionRecord | undefined,
    @Param("sessionId") sessionId: string,
    @Query("locale") locale: string | undefined,
    @Res({ passthrough: true }) reply: FastifyReply,
    @CorrelationId() correlationId?: string,
  ): Promise<Buffer> {
    const lng = isSupportedLocale(locale) ? locale : DEFAULT_LOCALE;
    const pdf = await this.funnel.reportPdf(session, sessionId, lng, correlationId);
    reply.header("content-type", "application/pdf");
    // Health data: never cached by anything between the person and edge-api.
    reply.header("cache-control", "no-store");
    reply.header(
      "content-disposition",
      `attachment; filename="the-somnus-orientacion-${pdf.createdAt.slice(0, 10)}.pdf"`,
    );
    reply.header("cross-origin-resource-policy", "same-site");
    return Buffer.from(pdf.pdfBase64, "base64");
  }

  @Post("sessions/:sessionId/rewind")
  @ApiOperation({ summary: "Go back to an answer to change it (Z1 correction)." })
  rewind(
    @CurrentSession() session: SessionRecord | undefined,
    @Param("sessionId") sessionId: string,
    @Body() body: FunnelRewindDto,
    @Query("panel") panel?: string,
    @CorrelationId() correlationId?: string,
  ): Promise<FunnelState> {
    return this.funnel.rewind(session, sessionId, body, wantsPanel(panel), correlationId);
  }
}
