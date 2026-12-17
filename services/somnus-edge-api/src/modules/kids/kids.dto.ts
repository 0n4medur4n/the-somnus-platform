import {
  KidsAnswerRequestSchema,
  KidsCreateRequestSchema,
  KidsRewindRequestSchema,
} from "@somnus/api-contracts";
import { createZodDto } from "nestjs-zod";

/** Validated at the edge before morpheo sees them. Free text with an email, a phone, or a national id is refused here and again in morpheo. */
export class KidsCreateDto extends createZodDto(KidsCreateRequestSchema) {}
export class KidsAnswerDto extends createZodDto(KidsAnswerRequestSchema) {}
export class KidsRewindDto extends createZodDto(KidsRewindRequestSchema) {}
