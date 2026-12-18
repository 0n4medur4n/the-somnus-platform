import { describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "../../lib/api.js";
import {
  classifyFailure,
  createApiTransport,
  MalformedResponse,
  MI_SUENO_DEVICE_STATUS_PATH,
  MI_SUENO_SYNC_PATH,
} from "./client.js";

const postMock = vi.hoisted(() => vi.fn());
vi.mock("../../lib/api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api.js")>()),
  api: { post: postMock },
}));

const DEVICE = "0f8fad5b-d9cb-469f-a165-70867728950e";
const KEY = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const SECRET = "A".repeat(43);
const REQUEST = {
  deviceId: DEVICE,
  deviceSecret: SECRET,
  items: [{ idempotencyKey: KEY, deviceId: DEVICE, deviceSeq: 1, kind: "a.b", payload: {} }],
};

describe("the Mi Sueño transport", () => {
  it("posts sync through the app's API client, with the engine's signal", async () => {
    const answer = { results: [{ idempotencyKey: KEY, outcome: "applied" }], deviceHighWater: 1 };
    postMock.mockResolvedValueOnce(answer);
    const signal = new AbortController().signal;
    expect(await createApiTransport().sync(REQUEST, signal)).toEqual(answer);
    expect(postMock).toHaveBeenCalledWith(MI_SUENO_SYNC_PATH, REQUEST, { signal });
  });

  it("posts device-status and checks the answer", async () => {
    const post = vi.fn().mockResolvedValueOnce({ status: "unknown" });
    const signal = new AbortController().signal;
    const transport = createApiTransport(post);
    expect(
      await transport.deviceStatus({ deviceId: DEVICE, deviceSecret: SECRET }, signal),
    ).toEqual({ status: "unknown" });
    expect(post).toHaveBeenCalledWith(
      MI_SUENO_DEVICE_STATUS_PATH,
      { deviceId: DEVICE, deviceSecret: SECRET },
      { signal },
    );
  });

  it("never passes on an answer that breaks the contract", async () => {
    const post = vi.fn().mockResolvedValue({ results: "nope" });
    const transport = createApiTransport(post);
    const signal = new AbortController().signal;
    await expect(transport.sync(REQUEST, signal)).rejects.toBeInstanceOf(MalformedResponse);
    await expect(
      transport.deviceStatus({ deviceId: DEVICE, deviceSecret: SECRET }, signal),
    ).rejects.toBeInstanceOf(MalformedResponse);
  });
});

describe("what a failure means", () => {
  it.each([
    [404, "off"],
    [401, "unauthenticated"],
    [412, "consent"],
    [400, "defect"],
    [403, "defect"],
    [409, "defect"],
    [408, "transient"],
    [429, "transient"],
    [500, "transient"],
    [502, "transient"],
    [503, "transient"],
  ] as const)("status %i is %s", (status, kind) => {
    expect(classifyFailure(new ApiRequestError(status, "X", "x"))).toBe(kind);
  });

  it.each([
    ["no network", new TypeError("Failed to fetch")],
    ["an abort", new DOMException("aborted", "AbortError")],
    ["a broken body", new SyntaxError("Unexpected token")],
    ["a malformed answer", new MalformedResponse()],
  ])("%s is transient: the item is kept and retried", (_label, error) => {
    expect(classifyFailure(error)).toBe("transient");
  });
});
