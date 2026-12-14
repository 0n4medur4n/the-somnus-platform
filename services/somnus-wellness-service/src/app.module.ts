import { Module } from "@nestjs/common";
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from "@nestjs/core";
import type { Logger } from "@somnus/observability";
import { ZodValidationPipe } from "nestjs-zod";
import { SomnusExceptionFilter } from "./common/filters/somnus-exception.filter.js";
import {
  CORRELATION_LOGGER,
  CorrelationInterceptor,
} from "./common/interceptors/correlation.interceptor.js";
import type { WellnessConfig } from "./config/wellness.config.js";
import { WELLNESS_CONFIG, WellnessConfigModule } from "./config/wellness-config.module.js";
import { createWellnessLogger } from "./infrastructure/logger/wellness-logger.js";
import { HealthModule } from "./modules/health/health.module.js";
import { VersionModule } from "./modules/version/version.module.js";

/**
 * The empty wellness service (ADR 0034, B2 PR 2): health and version only. No
 * business route, no table, no client for any other service.
 */
@Module({
  imports: [WellnessConfigModule, HealthModule, VersionModule],
  providers: [
    { provide: APP_FILTER, useClass: SomnusExceptionFilter },
    {
      provide: CORRELATION_LOGGER,
      useFactory: (config: WellnessConfig): Logger => createWellnessLogger(config),
      inject: [WELLNESS_CONFIG],
    },
    { provide: APP_INTERCEPTOR, useClass: CorrelationInterceptor },
    // Zod is the single source of truth for contracts (build plan §3.4).
    { provide: APP_PIPE, useClass: ZodValidationPipe },
  ],
})
export class AppModule {}
