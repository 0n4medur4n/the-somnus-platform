import { Controller, Get } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";

@ApiTags("health")
@Controller({ path: "health" })
export class HealthController {
  @Get("live")
  @ApiOperation({ summary: "Liveness probe. Always 200 if the process is up." })
  live(): { status: "ok" } {
    return { status: "ok" };
  }

  @Get("ready")
  @ApiOperation({ summary: "Readiness probe. Returns 200 when the service can serve traffic." })
  ready(): { status: "ready" } {
    // The service has no route that needs the database yet, so it is ready as
    // soon as it answers HTTP. The pool is lazy and is not opened by a probe
    // (build plan §2: no warm-up).
    return { status: "ready" };
  }
}
