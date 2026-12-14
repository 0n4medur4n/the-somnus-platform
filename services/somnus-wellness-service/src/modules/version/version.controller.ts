import { Controller, Get, Inject } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { WELLNESS_SERVICE_NAME, type WellnessConfig } from "../../config/wellness.config.js";
import { WELLNESS_CONFIG } from "../../config/wellness-config.module.js";

export type VersionInfo = {
  service: string;
  version: string;
  commit: string;
  env: string;
  node: string;
};

/**
 * Build information only. Each field is picked by name from the validated
 * configuration, so nothing else in the environment (the DSN above all) can
 * ever reach this response.
 */
@ApiTags("version")
@Controller({ path: "version" })
export class VersionController {
  constructor(@Inject(WELLNESS_CONFIG) private readonly config: WellnessConfig) {}

  @Get()
  @ApiOperation({ summary: "Service build info (service, version, commit, env, node)." })
  version(): VersionInfo {
    return {
      service: WELLNESS_SERVICE_NAME,
      version: this.config.SERVICE_VERSION,
      commit: this.config.SERVICE_COMMIT,
      env: this.config.NODE_ENV,
      node: process.versions.node,
    };
  }
}
