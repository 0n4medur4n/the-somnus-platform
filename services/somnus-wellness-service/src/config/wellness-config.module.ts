import { Global, Module } from "@nestjs/common";
import { loadWellnessConfig, type WellnessConfig } from "./wellness.config.js";

export const WELLNESS_CONFIG = Symbol("WELLNESS_CONFIG");

/** The validated configuration, read once. `main.ts` has already refused an invalid one. */
@Global()
@Module({
  providers: [
    { provide: WELLNESS_CONFIG, useFactory: (): WellnessConfig => loadWellnessConfig(process.env) },
  ],
  exports: [WELLNESS_CONFIG],
})
export class WellnessConfigModule {}
