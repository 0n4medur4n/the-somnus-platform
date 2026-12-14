import "reflect-metadata";
import helmet from "@fastify/helmet";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { AppModule } from "./app.module.js";
import { loadWellnessConfig, WellnessConfigError } from "./config/wellness.config.js";
import { SomnusLogger } from "./infrastructure/logger/somnus.logger.js";
import { createWellnessLogger } from "./infrastructure/logger/wellness-logger.js";

async function bootstrap(): Promise<void> {
  // Fail closed: an invalid configuration stops the process before Nest starts.
  const config = loadWellnessConfig(process.env);
  const logger = createWellnessLogger(config);
  SomnusLogger.replaceGlobalLogger(logger);

  const adapter = new FastifyAdapter({ logger: false, trustProxy: true, bodyLimit: 256 * 1024 });
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
    logger: new SomnusLogger(),
    abortOnError: false,
  });
  await app.register(helmet, { contentSecurityPolicy: false });
  app.enableShutdownHooks();

  const host = "0.0.0.0";
  await app.listen(config.PORT, host);
  logger.info("somnus-wellness-service listening", { port: config.PORT, host });
}

bootstrap().catch((err: unknown) => {
  if (err instanceof WellnessConfigError) {
    console.error(`[bootstrap] ${err.message}`);
  } else {
    // The error name only: a message, a stack or a driver error can carry a DSN.
    console.error(`[bootstrap] fatal: ${err instanceof Error ? err.name : "unknown error"}`);
  }
  process.exit(1);
});
