import { Module } from "@nestjs/common";
import { SessionsModule } from "../sessions/sessions.module.js";
import { PasskeyController } from "./passkey.controller.js";
import { PasskeyRegistrationService } from "./passkey.service.js";

@Module({
  imports: [SessionsModule],
  controllers: [PasskeyController],
  providers: [PasskeyRegistrationService],
})
export class PasskeyModule {}
