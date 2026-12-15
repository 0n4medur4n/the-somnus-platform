import { Controller, Get, Inject, ServiceUnavailableException } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { DB_HEALTH, type DbHealth } from "../../infrastructure/db/wellness-db.module.js";

@ApiTags("health")
@Controller({ path: "health" })
export class HealthController {
  constructor(@Inject(DB_HEALTH) private readonly db: DbHealth) {}

  @Get("live")
  @ApiOperation({ summary: "Liveness probe. Always 200 if the process is up." })
  live(): { status: "ok" } {
    return { status: "ok" };
  }

  @Get("ready")
  @ApiOperation({ summary: "Readiness probe. 200 only when the database answers." })
  async ready(): Promise<{ status: "ready" }> {
    try {
      await this.db.ping();
    } catch {
      // 503 (UPSTREAM_UNAVAILABLE in the §16 shape). No driver message: it can
      // carry the host or the database name.
      throw new ServiceUnavailableException();
    }
    return { status: "ready" };
  }
}
