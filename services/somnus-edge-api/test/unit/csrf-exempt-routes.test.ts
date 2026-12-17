import { describe, expect, it } from "vitest";
import { isCsrfExempt } from "../../src/bootstrap/harden.js";

/**
 * Which state-changing routes skip the CSRF gate. Each exemption is a route
 * with no session cookie to forge against; everything else must be protected.
 */
describe("CSRF exemptions", () => {
  it("exempts the anonymous v2 interview: start, answer, back and rewind", () => {
    for (const path of [
      "/v1/funnel/sessions",
      "/v1/funnel/sessions/3f1c2a/answers",
      "/v1/funnel/sessions/3f1c2a/back",
      "/v1/funnel/sessions/3f1c2a/rewind",
    ]) {
      expect(isCsrfExempt(path), path).toBe(true);
    }
  });

  it("exempts the anonymous Kids interview the same way", () => {
    for (const path of [
      "/v1/kids/sessions",
      "/v1/kids/sessions/3f1c2a/answers",
      "/v1/kids/sessions/3f1c2a/back",
      "/v1/kids/sessions/3f1c2a/rewind",
    ]) {
      expect(isCsrfExempt(path), path).toBe(true);
    }
    for (const path of [
      "/v1/kids",
      "/v1/kids/sessions/3f1c2a",
      "/v1/kids/sessions/3f1c2a/answers/extra",
    ]) {
      expect(isCsrfExempt(path), path).toBe(false);
    }
  });

  it("exempts nothing else under /v1/funnel", () => {
    for (const path of [
      "/v1/funnel",
      "/v1/funnel/config",
      "/v1/funnel/sessions/3f1c2a",
      "/v1/funnel/sessions/3f1c2a/report.pdf",
      "/v1/funnel/sessions/3f1c2a/answers/extra",
      "/v1/funnel/sessions//answers",
      "/v1/funnel/sessions/a/b/answers",
      "/v1/funnelx/sessions",
    ]) {
      expect(isCsrfExempt(path), path).toBe(false);
    }
  });

  it("keeps the routes that ride the session protected", () => {
    for (const path of [
      "/v1/assessments/claim",
      "/v1/invitations/accept",
      "/v1/me",
      "/v1/consents",
      "/v1/passkeys/registration/options",
      "/v1/passkeys/registration",
    ]) {
      expect(isCsrfExempt(path), path).toBe(false);
    }
  });

  it("exempts the anonymous Mi Sueño device check and nothing else of Mi Sueño", () => {
    expect(isCsrfExempt("/v1/mi-sueno/device-status")).toBe(true);
    for (const path of [
      "/v1/mi-sueno/sync",
      "/v1/mi-sueno/state",
      "/v1/mi-sueno/config",
      "/v1/mi-sueno/device-status/x",
      "/v1/mi-sueno/devices/status",
      "/v1/mi-sueno",
    ]) {
      expect(isCsrfExempt(path), path).toBe(false);
    }
  });

  it("still exempts the login bootstrap and the anonymous assessment routes", () => {
    for (const path of [
      "/v1/sessions",
      "/v1/auth/email-link",
      "/v1/passkeys/authentication/options",
      "/v1/passkeys/authentication",
      "/v1/assessments",
      "/v1/assessments/x/answers",
    ]) {
      expect(isCsrfExempt(path), path).toBe(true);
    }
  });

  it("exempts passkey sign-in exactly, and keeps registration behind the session", () => {
    expect(isCsrfExempt("/v1/passkeys/authentication/options")).toBe(true);
    expect(isCsrfExempt("/v1/passkeys/authentication")).toBe(true);
    expect(isCsrfExempt("/v1/passkeys/authentication/")).toBe(false);
    expect(isCsrfExempt("/v1/passkeys/authentication/extra")).toBe(false);
    expect(isCsrfExempt("/v1/passkeys")).toBe(false);
    expect(isCsrfExempt("/v1/passkeys/registration/options")).toBe(false);
    expect(isCsrfExempt("/v1/passkeys/registration")).toBe(false);
  });
});
