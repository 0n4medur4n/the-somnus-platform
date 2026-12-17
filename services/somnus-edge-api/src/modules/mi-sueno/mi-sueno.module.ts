import { Global, Module } from "@nestjs/common";
import type { CloudRunClient } from "@somnus/cloud-run-client";
import type { Logger } from "@somnus/observability";
import { ACCOUNT_ERASURE_STEP } from "../../common/account-erasure.js";
import { loadEdgeConfig } from "../../config/edge-config.js";
import { ROOT_LOGGER } from "../../infrastructure/logger/root-logger.js";
import { SessionsModule } from "../sessions/sessions.module.js";
import { MiSuenoController } from "./mi-sueno.controller.js";
import { MiSuenoAccessGuard, MiSuenoEnabledGuard } from "./mi-sueno.gates.js";
import {
  buildWellnessClient,
  MiSuenoProxyService,
  WELLNESS_CLIENT,
  WELLNESS_TIMEOUT_MS,
} from "./mi-sueno.service.js";
import {
  MI_SUENO_LOGGER,
  MI_SUENO_SETTINGS,
  type MiSuenoSettings,
  readMiSuenoSettings,
} from "./mi-sueno.settings.js";
import { MiSuenoAccountErasure } from "./mi-sueno-account-erasure.js";
import { MiSuenoDeviceStatusController } from "./mi-sueno-device-status.controller.js";
import { MiSuenoLogInterceptor } from "./mi-sueno-log.interceptor.js";

/**
 * The edge's Mi Sueño module (ADR 0034 §2, B2 PR 5). It proxies to the private
 * wellness service and owns nothing else. Off unless `WELLNESS_BASE_URL`,
 * `WELLNESS_AUDIENCE` and a well-formed `MI_SUENO_TEST_ACCOUNTS` are all set;
 * the settings are read once, here, and a bad value turns it off instead of
 * stopping the edge. It imports nothing from the Morpheo module, and Morpheo
 * nothing from it (ADR 0034 §5, `test/unit/mi-sueno-d1-wall.arch.test.ts`).
 *
 * Global for one export only: its step in account deletion, under the neutral
 * `ACCOUNT_ERASURE_STEP` token (B2 PR 6), so the `me` module takes the step
 * without importing this module.
 */
@Global()
@Module({
  imports: [SessionsModule],
  controllers: [MiSuenoController, MiSuenoDeviceStatusController],
  providers: [
    { provide: MI_SUENO_LOGGER, useValue: ROOT_LOGGER },
    {
      provide: MI_SUENO_SETTINGS,
      inject: [MI_SUENO_LOGGER],
      useFactory: (logger: Logger): MiSuenoSettings => readMiSuenoSettings(process.env, logger),
    },
    {
      provide: WELLNESS_CLIENT,
      inject: [MI_SUENO_SETTINGS],
      useFactory: (settings: MiSuenoSettings): Promise<CloudRunClient | null> =>
        buildWellnessClient(settings, loadEdgeConfig(process.env)),
    },
    {
      provide: WELLNESS_TIMEOUT_MS,
      useFactory: (): number => loadEdgeConfig(process.env).INTERNAL_TIMEOUT_MS,
    },
    MiSuenoProxyService,
    MiSuenoEnabledGuard,
    MiSuenoAccessGuard,
    MiSuenoLogInterceptor,
    MiSuenoAccountErasure,
    { provide: ACCOUNT_ERASURE_STEP, useExisting: MiSuenoAccountErasure },
  ],
  exports: [ACCOUNT_ERASURE_STEP],
})
export class MiSuenoModule {}
