import { MiSuenoTestAccountListSchema } from "@somnus/api-contracts";
import type { PersonScope } from "./person-scope.js";

/**
 * The service's own reading of the test-account list (ADR 0034 §8, second
 * check; owner decisions C8, C9). Parsed with the contracts schema:
 *
 * - missing, empty or "off": nobody is listed;
 * - malformed (an email, a name, a duplicate...): nobody is listed, and the
 *   caller logs that it is malformed, without any value from it.
 */
export type TestAccountList = {
  readonly listed: ReadonlySet<string>;
  readonly malformed: boolean;
};

export function readTestAccountList(raw: string | undefined): TestAccountList {
  if (raw === undefined) return { listed: new Set(), malformed: false };
  const parsed = MiSuenoTestAccountListSchema.safeParse(raw);
  if (!parsed.success) return { listed: new Set(), malformed: true };
  return { listed: new Set(parsed.data), malformed: false };
}

export function isListed(list: TestAccountList, scope: PersonScope): boolean {
  return list.listed.has(scope.userId);
}
