import type { EdgeConfig } from "../../config/edge-config.js";
import type { SessionClient } from "./classify-session.js";
import { CONSOLE_ABSOLUTE_MS } from "./session.service.js";

/**
 * The cookie written for a session. A console session is Secure, HttpOnly
 * and SameSite=Strict. Domain is set only when the deployment configured
 * one, which is the same rule the email-link sign-in uses. maxAge for a
 * console session is the 10 hour absolute limit.
 */
export function sessionCookieOptions(
  config: EdgeConfig,
  session: { client?: SessionClient },
): {
  httpOnly: true;
  secure: boolean;
  sameSite: "lax" | "strict" | "none";
  signed: true;
  path: "/";
  maxAge: number;
  domain?: string;
} {
  const maxAge =
    session.client === "console" ? CONSOLE_ABSOLUTE_MS / 1000 : config.SESSION_TTL_SECONDS;
  return {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: session.client === "console" ? "strict" : config.COOKIE_SAMESITE,
    signed: true,
    path: "/",
    maxAge,
    ...(config.COOKIE_DOMAIN ? { domain: config.COOKIE_DOMAIN } : {}),
  };
}
