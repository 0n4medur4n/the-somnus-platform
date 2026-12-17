import { Body, Controller, Get, Param, Post, Query, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import {
  DEFAULT_LOCALE,
  isSupportedLocale,
  type KidsState,
  type SupportedLocale,
} from "@somnus/api-contracts";
import { CorrelationId } from "../../common/interceptors/correlation-id.decorator.js";
import { CurrentSession } from "../sessions/current-session.decorator.js";
import { OptionalSessionGuard } from "../sessions/optional-session.guard.js";
import type { SessionRecord } from "../sessions/session.service.js";
import { KidsAnswerDto, KidsCreateDto, KidsRewindDto } from "./kids.dto.js";
import { KidsProxyService } from "./kids.service.js";

/**
 * Morpheo Kids. Open to a guardian. The engine in morpheo serves each step.
 */
@ApiTags("kids")
@Controller({ path: "v1/kids" })
@UseGuards(OptionalSessionGuard)
export class KidsController {
  constructor(private readonly kids: KidsProxyService) {}

  @Post("sessions")
  @ApiOperation({ summary: "Start a Kids interview for a guardian." })
  create(
    @CurrentSession() session: SessionRecord | undefined,
    @Body() body: KidsCreateDto,
    @CorrelationId() correlationId?: string,
  ): Promise<KidsState> {
    return this.kids.create(session, body, correlationId);
  }

  @Get("sessions/:sessionId")
  @ApiOperation({ summary: "The Kids interview as it stands." })
  get(
    @CurrentSession() session: SessionRecord | undefined,
    @Param("sessionId") sessionId: string,
    @Query("locale") locale: string | undefined,
    @CorrelationId() correlationId?: string,
  ): Promise<KidsState> {
    return this.kids.get(session, sessionId, asLocale(locale), correlationId);
  }

  @Post("sessions/:sessionId/answers")
  @ApiOperation({ summary: "Answer the Kids step being served." })
  answer(
    @CurrentSession() session: SessionRecord | undefined,
    @Param("sessionId") sessionId: string,
    @Body() body: KidsAnswerDto,
    @Query("locale") locale: string | undefined,
    @CorrelationId() correlationId?: string,
  ): Promise<KidsState> {
    return this.kids.answer(session, sessionId, body, asLocale(locale), correlationId);
  }

  @Post("sessions/:sessionId/back")
  @ApiOperation({ summary: "Drop the last Kids answer." })
  back(
    @CurrentSession() session: SessionRecord | undefined,
    @Param("sessionId") sessionId: string,
    @Query("locale") locale: string | undefined,
    @CorrelationId() correlationId?: string,
  ): Promise<KidsState> {
    return this.kids.back(session, sessionId, asLocale(locale), correlationId);
  }

  @Post("sessions/:sessionId/rewind")
  @ApiOperation({ summary: "Change one Kids answer." })
  rewind(
    @CurrentSession() session: SessionRecord | undefined,
    @Param("sessionId") sessionId: string,
    @Body() body: KidsRewindDto,
    @Query("locale") locale: string | undefined,
    @CorrelationId() correlationId?: string,
  ): Promise<KidsState> {
    return this.kids.rewind(session, sessionId, body, asLocale(locale), correlationId);
  }
}

function asLocale(value: string | undefined): SupportedLocale {
  return isSupportedLocale(value) ? value : DEFAULT_LOCALE;
}
