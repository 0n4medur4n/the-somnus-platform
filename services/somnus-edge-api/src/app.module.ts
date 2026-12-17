import { Module } from "@nestjs/common";
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from "@nestjs/core";
import { ZodValidationPipe as NestjsZodValidationPipe } from "nestjs-zod";
import { SomnusExceptionFilter } from "./common/filters/somnus-exception.filter.js";
import {
  CORRELATION_LOGGER,
  CorrelationInterceptor,
} from "./common/interceptors/correlation.interceptor.js";
import { EventsModule } from "./infrastructure/events/events.module.js";
import { FirebaseModule } from "./infrastructure/firebase/firebase.module.js";
import { InternalClientsModule } from "./infrastructure/internal-clients/internal-clients.module.js";
import { ROOT_LOGGER } from "./infrastructure/logger/root-logger.js";
import { AdminModule } from "./modules/admin/admin.module.js";
import { AuthEmailLinkModule } from "./modules/auth-email-link/auth-email-link.module.js";
import { ConsentModule } from "./modules/consent/consent.module.js";
import { FunnelModule } from "./modules/funnel/funnel.module.js";
import { KidsModule } from "./modules/kids/kids.module.js";
import { HealthModule } from "./modules/health/health.module.js";
import { MeModule } from "./modules/me/me.module.js";
import { MiSuenoModule } from "./modules/mi-sueno/mi-sueno.module.js";
import { MorpheoModule } from "./modules/morpheo/morpheo.module.js";
import { OrganizationsModule } from "./modules/organizations/organizations.module.js";
import { PasskeyModule } from "./modules/passkeys/passkey.module.js";
import { PlatformInvitationModule } from "./modules/platform-invitation/platform-invitation.module.js";
import { RegistrationModule } from "./modules/registration/registration.module.js";
import { ReportsModule } from "./modules/reports/reports.module.js";
import { SessionsModule } from "./modules/sessions/sessions.module.js";
import { StaffInvitationModule } from "./modules/staff-invitation/staff-invitation.module.js";
import { VersionModule } from "./modules/version/version.module.js";

export { ROOT_LOGGER };

@Module({
  imports: [
    AdminModule,
    EventsModule,
    FirebaseModule,
    InternalClientsModule,
    HealthModule,
    VersionModule,
    SessionsModule,
    MeModule,
    ConsentModule,
    FunnelModule,
    KidsModule,
    RegistrationModule,
    StaffInvitationModule,
    PlatformInvitationModule,
    OrganizationsModule,
    PasskeyModule,
    MorpheoModule,
    MiSuenoModule,
    ReportsModule,
    AuthEmailLinkModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: SomnusExceptionFilter },
    { provide: CORRELATION_LOGGER, useValue: ROOT_LOGGER },
    { provide: APP_INTERCEPTOR, useClass: CorrelationInterceptor },
    // Global: nestjs-zod's pipe validates any @Body()/@Param()/@Query()
    // whose declared type is a `createZodDto` class (session.dto.ts) and
    // passes everything else through untouched (build plan §3.4: Zod is
    // the single source of truth for contracts).
    { provide: APP_PIPE, useClass: NestjsZodValidationPipe },
  ],
})
export class AppModule {}
