import { Module } from "@nestjs/common";
import { PasskeyCeremonyController } from "./passkey-ceremony.controller.js";
import { PasskeyWebAuthnService } from "./passkey-webauthn.service.js";

/**
 * The passkey ceremony. The only HTTP surface is internal, for edge-api.
 * The module does not read WEBAUTHN_* while it is constructed.
 */
@Module({
  controllers: [PasskeyCeremonyController],
  providers: [PasskeyWebAuthnService],
  exports: [PasskeyWebAuthnService],
})
export class PasskeyModule {}
