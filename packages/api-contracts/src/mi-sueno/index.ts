import type { z } from "zod";
import {
  MiSuenoConfigResponseSchema,
  MiSuenoDeviceStatusRequestSchema,
  MiSuenoDeviceStatusResponseSchema,
  MiSuenoEraseResponseSchema,
  MiSuenoStateQuerySchema,
  MiSuenoStateResponseSchema,
} from "./account.js";
import {
  MiSuenoDeviceSecretSchema,
  MiSuenoRefusalCodeSchema,
  MiSuenoSyncItemResultSchema,
  MiSuenoSyncItemSchema,
  MiSuenoSyncKindSchema,
  MiSuenoSyncOutcomeSchema,
  MiSuenoSyncRequestSchema,
  MiSuenoSyncResponseSchema,
  MiSuenoUuidSchema,
} from "./sync.js";
import { MiSuenoTestAccountListSchema } from "./test-accounts.js";

export {
  MI_SUENO_DEVICE_STATUSES,
  type MiSuenoConfigResponse,
  MiSuenoConfigResponseSchema,
  type MiSuenoDeviceStatusRequest,
  MiSuenoDeviceStatusRequestSchema,
  type MiSuenoDeviceStatusResponse,
  MiSuenoDeviceStatusResponseSchema,
  type MiSuenoEraseResponse,
  MiSuenoEraseResponseSchema,
  type MiSuenoStateQuery,
  MiSuenoStateQuerySchema,
  type MiSuenoStateResponse,
  MiSuenoStateResponseSchema,
} from "./account.js";
export {
  MI_SUENO_REFUSAL_CODES,
  MI_SUENO_SYNC_MAX_ITEMS,
  MI_SUENO_SYNC_OUTCOMES,
  MiSuenoDeviceSecretSchema,
  type MiSuenoRefusalCode,
  MiSuenoRefusalCodeSchema,
  type MiSuenoSyncItem,
  type MiSuenoSyncItemResult,
  MiSuenoSyncItemResultSchema,
  MiSuenoSyncItemSchema,
  MiSuenoSyncKindSchema,
  type MiSuenoSyncOutcome,
  MiSuenoSyncOutcomeSchema,
  type MiSuenoSyncRequest,
  MiSuenoSyncRequestSchema,
  type MiSuenoSyncResponse,
  MiSuenoSyncResponseSchema,
  MiSuenoUuidSchema,
} from "./sync.js";
export {
  MI_SUENO_TEST_ACCOUNTS_MAX,
  MI_SUENO_TEST_ACCOUNTS_OFF,
  type MiSuenoTestAccountList,
  MiSuenoTestAccountListSchema,
} from "./test-accounts.js";

/**
 * Every Mi Sueño schema, by name. A test walks this table to prove that no
 * contract carries a points, score or streak field (ADR 0028 rule 6), and
 * another proves that no exported schema is missing from it.
 */
export const MI_SUENO_CONTRACT_SCHEMAS: Readonly<Record<string, z.ZodType>> = {
  MiSuenoConfigResponseSchema,
  MiSuenoDeviceSecretSchema,
  MiSuenoDeviceStatusRequestSchema,
  MiSuenoDeviceStatusResponseSchema,
  MiSuenoEraseResponseSchema,
  MiSuenoRefusalCodeSchema,
  MiSuenoStateQuerySchema,
  MiSuenoStateResponseSchema,
  MiSuenoSyncItemResultSchema,
  MiSuenoSyncItemSchema,
  MiSuenoSyncKindSchema,
  MiSuenoSyncOutcomeSchema,
  MiSuenoSyncRequestSchema,
  MiSuenoSyncResponseSchema,
  MiSuenoTestAccountListSchema,
  MiSuenoUuidSchema,
};
