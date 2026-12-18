import { Body, Controller, Get, Header, Param, Post, Query, UseGuards } from "@nestjs/common";
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";
import {
  DEFAULT_LOCALE,
  isSupportedLocale,
  type KidsDiaryState,
  type KidsState,
  type SupportedLocale,
} from "@somnus/api-contracts";
import { CorrelationId } from "../../common/interceptors/correlation-id.decorator.js";
import { CurrentSession } from "../sessions/current-session.decorator.js";
import { OptionalSessionGuard } from "../sessions/optional-session.guard.js";
import type { SessionRecord } from "../sessions/session.service.js";
import {
  KidsAnswerDto,
  KidsCreateDto,
  KidsDiaryEntryDto,
  KidsDiaryStateDto,
  KidsRewindDto,
  KidsStateDto,
} from "./kids.dto.js";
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
  @ApiCreatedResponse({ type: KidsStateDto })
  @ApiOperation({ summary: "Start a Kids interview for a guardian." })
  create(
    @CurrentSession() session: SessionRecord | undefined,
    @Body() body: KidsCreateDto,
    @CorrelationId() correlationId?: string,
  ): Promise<KidsState> {
    return this.kids.create(session, body, correlationId);
  }

  @Get("sessions/:sessionId")
  @ApiOkResponse({ type: KidsStateDto })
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
  @ApiCreatedResponse({ type: KidsStateDto })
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
  @ApiCreatedResponse({ type: KidsStateDto })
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
  @ApiCreatedResponse({ type: KidsStateDto })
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

  @Get("sessions/:sessionId/diary")
  @Header("Cache-Control", "private, no-store")
  @ApiOkResponse({ type: KidsDiaryStateDto })
  diary(
    @CurrentSession() session: SessionRecord | undefined,
    @Param("sessionId") sessionId: string,
    @CorrelationId() correlationId?: string,
  ): Promise<KidsDiaryState> {
    return this.kids.diary(session, sessionId, correlationId);
  }

  @Post("sessions/:sessionId/diary")
  @Header("Cache-Control", "private, no-store")
  @ApiCreatedResponse({ type: KidsDiaryStateDto })
  recordDiary(
    @CurrentSession() session: SessionRecord | undefined,
    @Param("sessionId") sessionId: string,
    @Body() body: KidsDiaryEntryDto,
    @CorrelationId() correlationId?: string,
  ): Promise<KidsDiaryState> {
    return this.kids.diary(session, sessionId, correlationId, body);
  }
}

function asLocale(value: string | undefined): SupportedLocale {
  return isSupportedLocale(value) ? value : DEFAULT_LOCALE;
}
