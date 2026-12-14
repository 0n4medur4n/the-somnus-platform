import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from "@nestjs/swagger";
import { cleanupOpenApiDoc } from "nestjs-zod";

/**
 * The service's OpenAPI document, built from its routes and Zod DTOs (build plan
 * §3.4: generated, never hand-written). One builder for the generator script and
 * for the contract test, so the test checks what the script writes.
 */
export function createOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle("The Somnus — Wellness Service")
    .setDescription(
      "Mi Sueño (ADR 0034). Private Cloud Run service, reached only through the edge.",
    )
    // Fixed, so the committed file does not change with the build environment.
    .setVersion("0.0.0")
    .build();
  return cleanupOpenApiDoc(SwaggerModule.createDocument(app, config));
}
