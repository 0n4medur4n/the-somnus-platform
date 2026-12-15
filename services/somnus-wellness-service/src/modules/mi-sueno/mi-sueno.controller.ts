import { Body, Controller, Get, HttpCode, Post, Query } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import {
  MiSuenoDeviceStatusRequestSchema,
  type MiSuenoDeviceStatusResponse,
  type MiSuenoEraseResponse,
  MiSuenoStateQuerySchema,
  type MiSuenoStateResponse,
  MiSuenoSyncRequestSchema,
  type MiSuenoSyncResponse,
} from "@somnus/api-contracts";
import { createZodDto } from "nestjs-zod";
import type { PersonScope } from "../../domain/person-scope.js";
import { AccountService } from "./account.service.js";
import { MiSuenoActor } from "./actor.js";
import { SyncService } from "./sync.service.js";
import { TestAccountGate } from "./test-account.gate.js";

class SyncRequestDto extends createZodDto(MiSuenoSyncRequestSchema) {}
class StateQueryDto extends createZodDto(MiSuenoStateQuerySchema) {}
class DeviceStatusRequestDto extends createZodDto(MiSuenoDeviceStatusRequestSchema) {}

/**
 * The service's internal routes, called only by the edge (ADR 0034 §2). The
 * URL never names a kind (ADR 0036 §2): every write is the one sync route.
 */
@ApiTags("mi-sueno")
@Controller({ path: "internal/v1/mi-sueno" })
export class MiSuenoController {
  constructor(
    private readonly sync: SyncService,
    private readonly account: AccountService,
    private readonly gate: TestAccountGate,
  ) {}

  @Post("sync")
  @HttpCode(200)
  @ApiOperation({ summary: "The one Mi Sueño write route: items in device order." })
  async syncItems(
    @MiSuenoActor() scope: PersonScope,
    @Body() body: SyncRequestDto,
  ): Promise<MiSuenoSyncResponse> {
    this.gate.assertListed(scope);
    return this.sync.sync(scope, body);
  }

  @Get("state")
  @ApiOperation({ summary: "The asking device's high-water mark, in the person's scope." })
  async state(
    @MiSuenoActor() scope: PersonScope,
    @Query() query: StateQueryDto,
  ): Promise<MiSuenoStateResponse> {
    this.gate.assertListed(scope);
    return this.account.state(scope, query.deviceId);
  }

  @Post("erase")
  @HttpCode(200)
  @ApiOperation({ summary: "Erases every Mi Sueño row of the person. Not gated by the test list." })
  async erase(@MiSuenoActor() scope: PersonScope): Promise<MiSuenoEraseResponse> {
    return this.account.erase(scope);
  }

  @Post("devices/status")
  @HttpCode(200)
  @ApiOperation({ summary: "Anonymous: whether a device still exists (known or unknown)." })
  async deviceStatus(@Body() body: DeviceStatusRequestDto): Promise<MiSuenoDeviceStatusResponse> {
    return this.account.deviceStatus(body);
  }
}
