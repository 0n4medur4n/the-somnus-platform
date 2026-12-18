import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The optional abort signal (Mi Sueño's 30 s timeout). The existing transport
 * tests in api.test.ts run unchanged; these only add what the option does.
 */

const BASE = "http://edge.test";

async function loadApi() {
  vi.resetModules();
  vi.doMock("../config/env.js", () => ({ env: { VITE_EDGE_API_URL: BASE } }));
  return import("./api.js");
}

type Init = RequestInit & { headers: Record<string, string> };

function stubFetch(): Array<{ url: string; init: Init }> {
  const calls: Array<{ url: string; init: Init }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: Init) => {
      calls.push({ url, init });
      if (init.signal?.aborted) throw new DOMException("aborted", "AbortError");
      const body = url.endsWith("/v1/sessions/csrf") ? { csrfToken: "t" } : { ok: true };
      return { status: 200, text: async () => JSON.stringify(body) };
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("../config/env.js");
});

describe("api client: abort signal", () => {
  it("passes the signal to every fetch of the request, the token fetch included", async () => {
    const calls = stubFetch();
    const { api } = await loadApi();
    const controller = new AbortController();
    expect(await api.post("/v1/mi-sueno/sync", { a: 1 }, { signal: controller.signal })).toEqual({
      ok: true,
    });
    expect(calls.map((call) => call.url)).toEqual([
      `${BASE}/v1/sessions/csrf`,
      `${BASE}/v1/mi-sueno/sync`,
    ]);
    for (const call of calls) expect(call.init.signal).toBe(controller.signal);
    expect(calls[1]?.init.headers["x-csrf-token"]).toBe("t");
  });

  it("sends no signal at all when none is given: requests are as before", async () => {
    const calls = stubFetch();
    const { api } = await loadApi();
    await api.post("/v1/anything", { a: 1 });
    await api.get("/v1/me");
    for (const call of calls) expect("signal" in call.init).toBe(false);
  });

  it("rejects with the abort, not with an answer, when the signal has fired", async () => {
    stubFetch();
    const { api } = await loadApi();
    const controller = new AbortController();
    controller.abort();
    await expect(
      api.post("/v1/mi-sueno/sync", {}, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
