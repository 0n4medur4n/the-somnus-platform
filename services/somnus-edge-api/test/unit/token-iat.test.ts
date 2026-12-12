import { afterEach, describe, expect, it, vi } from "vitest";
import { tokenRejectionLog } from "../../src/modules/sessions/sessions.controller.js";
import { waitUntilTokenIsIssued } from "../support/emulator.js";

function tokenWith(payload: unknown): string {
  return `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;
}

describe("waitUntilTokenIsIssued", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves immediately when iat is already in the past", async () => {
    vi.useFakeTimers();
    const iat = Math.floor(Date.now() / 1000) - 5;
    await expect(waitUntilTokenIsIssued(tokenWith({ iat }))).resolves.toBeUndefined();
  });

  it("waits out an iat at most two seconds ahead, and does not wait longer than that", async () => {
    vi.useFakeTimers();
    const now = Date.now();
    const soon = Math.floor(now / 1000) + 1;
    let finished = false;
    const pending = waitUntilTokenIsIssued(tokenWith({ iat: soon })).then(() => {
      finished = true;
    });
    await vi.advanceTimersByTimeAsync(soon * 1000 - now - 1);
    expect(finished).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(finished).toBe(true);

    const far = Math.floor(Date.now() / 1000) + 5;
    await expect(waitUntilTokenIsIssued(tokenWith({ iat: far }))).resolves.toBeUndefined();
  });
});

describe("tokenRejectionLog", () => {
  it("keeps the verifier code and message", () => {
    const error = Object.assign(new Error("Firebase ID token has expired."), {
      code: "auth/id-token-expired",
    });
    expect(tokenRejectionLog(error)).toBe("auth/id-token-expired: Firebase ID token has expired.");
  });

  it("drops a message that contains a token and never includes the token", () => {
    const leaked = tokenWith({ sub: "person@example.com" });
    const error = Object.assign(new Error(`bad ${leaked}`), { code: "auth/argument-error" });
    const line = tokenRejectionLog(error);
    expect(line).toBe("auth/argument-error");
    expect(line).not.toContain("eyJ");
    expect(line).not.toContain("person@example.com");
  });

  it("names a missing auth_time without a code", () => {
    expect(tokenRejectionLog(new Error("auth_time"))).toBe("unknown: auth_time");
  });
});
