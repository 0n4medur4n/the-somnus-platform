import { Module } from "@nestjs/common";
import { AccountService } from "./account.service.js";
import { MiSuenoController } from "./mi-sueno.controller.js";
import { SyncService } from "./sync.service.js";
import { TestAccountGate } from "./test-account.gate.js";
import { productionWriteKinds, WRITE_KINDS } from "./write-kinds.js";

@Module({
  controllers: [MiSuenoController],
  providers: [
    SyncService,
    AccountService,
    TestAccountGate,
    { provide: WRITE_KINDS, useFactory: productionWriteKinds },
  ],
})
export class MiSuenoModule {}
