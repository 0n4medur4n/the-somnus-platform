import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api.js";
import { edge } from "./edge.js";

vi.mock("./api.js", () => ({ api: { get: vi.fn(), post: vi.fn() } }));

describe("Kids requests through edge", () => {
  beforeEach(() => vi.clearAllMocks());

  it("uses the same encoded session and locale for the interview", async () => {
    const path = "/v1/kids/sessions/test%2Fsession";
    const create = {
      ageMonths: 84,
      guardianConfirmed: true,
      consentGiven: true,
      locale: "ca",
    } as const;
    await edge.startKids(create);
    await edge.getKids("test/session", "ca");
    const answer = { key: "story", revision: 3, absence: "declined" } as const;
    await edge.answerKids("test/session", answer, "ca");
    await edge.backKids("test/session", "ca");
    await edge.rewindKids("test/session", "age", 4, "ca");
    expect(api.get).toHaveBeenCalledWith(`${path}?locale=ca`);
    expect(vi.mocked(api.post).mock.calls).toEqual([
      ["/v1/kids/sessions", create],
      [`${path}/answers?locale=ca`, answer],
      [`${path}/back?locale=ca`],
      [`${path}/rewind?locale=ca`, { key: "age", revision: 4 }],
    ]);
  });

  it("saves diary days through the owned session without changing interview revision", async () => {
    const path = "/v1/kids/sessions/test%2Fsession/diary";
    const entry = {
      localDate: "2026-12-17",
      timezone: "UTC",
      observer: "mother",
      dayType: "school",
      bed: null,
      attempt: null,
      onset: null,
      finalWake: null,
      rise: null,
      wakeIntervals: null,
      napIntervals: [],
      notes: {},
    } as const;
    await edge.getKidsDiary("test/session");
    await edge.recordKidsDiary("test/session", { ...entry, napIntervals: [] });
    expect(api.get).toHaveBeenCalledExactlyOnceWith(path);
    expect(api.post).toHaveBeenCalledExactlyOnceWith(path, entry);
  });
});
