import { Module } from "@nestjs/common";
import { SessionsModule } from "../sessions/sessions.module.js";
import { PasskeyController } from "./passkey.controller.js";
import { PasskeyRegistrationService } from "./passkey.service.js";
import { PasskeyAuthenticationController } from "./passkey-authentication.controller.js";
import { PasskeyAuthenticationService } from "./passkey-authentication.service.js";

@Module({
  imports: [SessionsModule],
  controllers: [PasskeyController, PasskeyAuthenticationController],
  providers: [PasskeyRegistrationService, PasskeyAuthenticationService],
})
export class PasskeyModule {}
