import { Inject, Injectable } from "@nestjs/common";
import { ErrorCode, SomnusError } from "@somnus/errors";
import type { Logger } from "@somnus/observability";
import { CORRELATION_LOGGER } from "../../common/interceptors/correlation.interceptor.js";
import type { PersonScope } from "../../domain/person-scope.js";
import { isListed, readTestAccountList, type TestAccountList } from "../../domain/test-accounts.js";

export const TEST_ACCOUNTS_ENV = "MI_SUENO_TEST_ACCOUNTS";

/**
 * The service's second check of the test-account list (ADR 0034 §8): the edge
 * answers 404 to anyone not listed, and this refuses them again. Read once at
 * startup; a new list means a new revision. Malformed means off for everyone
 * and one error line that names the variable and nothing from its value (C9).
 * Erase does not go through it: an account removed from the list must still be
 * erasable.
 */
@Injectable()
export class TestAccountGate {
  private readonly list: TestAccountList;

  constructor(@Inject(CORRELATION_LOGGER) logger: Logger) {
    this.list = readTestAccountList(process.env[TEST_ACCOUNTS_ENV]);
    if (this.list.malformed) {
      logger.error(`${TEST_ACCOUNTS_ENV} is malformed; Mi Sueño is off for everyone`);
    }
  }

  /** 404 for anyone not listed, the same answer as a route that does not exist. */
  assertListed(scope: PersonScope): void {
    if (!isListed(this.list, scope)) {
      throw new SomnusError(ErrorCode.NOT_FOUND, "Not found.", { correlationId: "mi-sueno" });
    }
  }
}
