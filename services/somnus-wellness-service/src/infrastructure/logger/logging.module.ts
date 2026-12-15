import { Global, Module } from "@nestjs/common";
import type { Logger } from "@somnus/observability";
import { CORRELATION_LOGGER } from "../../common/interceptors/correlation.interceptor.js";
import type { WellnessConfig } from "../../config/wellness.config.js";
import { WELLNESS_CONFIG } from "../../config/wellness-config.module.js";
import { createWellnessLogger } from "./wellness-logger.js";

/** The redacting JSON logger, one for the whole service. */
@Global()
@Module({
  providers: [
    {
      provide: CORRELATION_LOGGER,
      useFactory: (config: WellnessConfig): Logger => createWellnessLogger(config),
      inject: [WELLNESS_CONFIG],
    },
  ],
  exports: [CORRELATION_LOGGER],
})
export class LoggingModule {}
