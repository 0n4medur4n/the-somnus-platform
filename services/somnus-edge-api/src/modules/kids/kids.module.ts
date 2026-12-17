import { Module } from "@nestjs/common";
import { SessionsModule } from "../sessions/sessions.module.js";
import { KidsController } from "./kids.controller.js";
import { KidsProxyService } from "./kids.service.js";

/** The paediatric interview proxy. The morpheo client comes from InternalClientsModule. */
@Module({
  imports: [SessionsModule],
  controllers: [KidsController],
  providers: [KidsProxyService],
  exports: [KidsProxyService],
})
export class KidsModule {}
