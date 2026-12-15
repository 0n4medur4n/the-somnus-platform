import {
  BadRequestException,
  HttpException,
  Logger as NestLogger,
  NotFoundException,
} from "@nestjs/common";
import { SomnusError } from "@somnus/errors";
import { describe, expect, it, vi } from "vitest";
import { SomnusExceptionFilter } from "../../src/common/filters/somnus-exception.filter.js";

function run(exception: unknown, correlationId?: string): { status: number; body: unknown } {
  const sent: { status: number; body: unknown } = { status: 0, body: undefined };
  const reply = {
    status(code: number) {
      sent.status = code;
      return this;
    },
    send(body: unknown) {
      sent.body = body;
      return this;
    },
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => reply,
      getRequest: () => (correlationId ? { correlationId } : {}),
    }),
  };
  new SomnusExceptionFilter().catch(exception, host as never);
  return sent;
}

describe("the exception filter maps every error to the §16 shape", () => {
  it("keeps a SomnusError's code and status", () => {
    const { status, body } = run(
      new SomnusError("FORBIDDEN", "not allowed", { correlationId: "corr-1" }),
      "corr-1",
    );
    expect(status).toBe(403);
    expect(body).toMatchObject({ error: { code: "FORBIDDEN", correlationId: "corr-1" } });
  });

  it.each([
    [new BadRequestException(), 400, "VALIDATION_FAILED"],
    [new HttpException("x", 401), 401, "UNAUTHENTICATED"],
    [new HttpException("x", 403), 403, "FORBIDDEN"],
    [new NotFoundException(), 404, "NOT_FOUND"],
    [new HttpException("x", 409), 409, "CONFLICT"],
    [new HttpException("x", 429), 429, "RATE_LIMITED"],
    [new HttpException("x", 503), 503, "UPSTREAM_UNAVAILABLE"],
    [new HttpException("x", 418), 418, "INTERNAL"],
  ])("maps an HttpException to its code (%#)", (exception, status, code) => {
    const result = run(exception);
    expect(result.status).toBe(status);
    expect(result.body).toMatchObject({ error: { code, correlationId: "unknown" } });
  });

  it("turns anything else into INTERNAL without its message", () => {
    const { status, body } = run(new Error("mysql://u:secret@h/somnus_wellness failed"));
    expect(status).toBe(500);
    expect(body).toMatchObject({ error: { code: "INTERNAL" } });
    expect(JSON.stringify(body)).not.toContain("secret");
  });

  it("logs the error name, never its message", () => {
    const warn = vi.spyOn(NestLogger.prototype, "warn").mockImplementation(() => undefined);
    run(new TypeError("mysql://u:secret@h/somnus_wellness minutes=30"));
    expect(warn).toHaveBeenCalledWith("unhandled error: TypeError");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret");
    warn.mockRestore();
  });

  it("handles a thrown non-Error", () => {
    expect(run("plain string").status).toBe(500);
  });
});
