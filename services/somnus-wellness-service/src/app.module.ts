import { Module } from "@nestjs/common";
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from "@nestjs/core";
import { ZodValidationPipe } from "nestjs-zod";
import { SomnusExceptionFilter } from "./common/filters/somnus-exception.filter.js";
import { CorrelationInterceptor } from "./common/interceptors/correlation.interceptor.js";
import { WellnessConfigModule } from "./config/wellness-config.module.js";
import { WellnessDbModule } from "./infrastructure/db/wellness-db.module.js";
import { LoggingModule } from "./infrastructure/logger/logging.module.js";
import { HealthModule } from "./modules/health/health.module.js";
import { MiSuenoModule } from "./modules/mi-sueno/mi-sueno.module.js";
import { VersionModule } from "./modules/version/version.module.js";

/**
 * The wellness service (ADR 0034): health, version and the Mi Sueño sync core
 * (internal routes, called only by the edge). No client for any other service.
 */
@Module({
  imports: [
    WellnessConfigModule,
    LoggingModule,
    WellnessDbModule,
    HealthModule,
    VersionModule,
    MiSuenoModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: SomnusExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: CorrelationInterceptor },
    // Zod is the single source of truth for contracts (build plan §3.4).
    { provide: APP_PIPE, useClass: ZodValidationPipe },
  ],
})
export class AppModule {}
