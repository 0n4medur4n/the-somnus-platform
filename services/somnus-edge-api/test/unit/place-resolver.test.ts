import { describe, expect, it } from "vitest";
import {
  NOT_PLACED,
  PlaceResolver,
  placeOf,
  spanishRegion,
} from "../../src/infrastructure/geolocation/place-resolver.js";

/** Emergency numbers by place (ADR 0033): the IP gives codes, never more. */
describe("place of a connection", () => {
  it("names Spain's communities as DB-IP writes them, in English", () => {
    expect(spanishRegion("Catalonia")).toBe("ES-CT");
    expect(spanishRegion("Andalusia")).toBe("ES-AN");
    expect(spanishRegion("Basque Country")).toBe("ES-PV");
    expect(spanishRegion("Castille and León")).toBe("ES-CL");
    expect(spanishRegion("Castilla-La Mancha")).toBe("ES-CM");
    expect(spanishRegion("Aragon")).toBe("ES-AR");
    expect(spanishRegion("Balearic Islands")).toBe("ES-IB");
    expect(spanishRegion("Canary Islands")).toBe("ES-CN");
    expect(spanishRegion("Valencia")).toBe("ES-VC");
    expect(spanishRegion("Madrid")).toBe("ES-MD");
    expect(spanishRegion("Atlantis")).toBeUndefined();
    expect(spanishRegion(undefined)).toBeUndefined();
  });

  it("gives a region only in Spain, the country elsewhere, '--' when unsure", () => {
    const es = (name: string) => ({
      country: { iso_code: "ES" },
      subdivisions: [{ names: { en: name } }],
    });
    expect(placeOf(es("Catalonia"))).toBe("ES-CT");
    expect(placeOf(es("Nowhere"))).toBe("ES");
    expect(placeOf({ country: { iso_code: "ES" } })).toBe("ES");
    expect(
      placeOf({ country: { iso_code: "FR" }, subdivisions: [{ names: { en: "Brittany" } }] }),
    ).toBe("FR");
    expect(placeOf({ country: { iso_code: "ESP" } })).toBe(NOT_PLACED);
    expect(placeOf({})).toBe(NOT_PLACED);
    expect(placeOf(null)).toBe(NOT_PLACED);
  });

  it("never fails an interview: no IP, no database or a lookup error are '--'", () => {
    const seen: string[] = [];
    const resolver = PlaceResolver.withLookup({
      get: (ip) => {
        seen.push(ip);
        if (ip === "bad") throw new Error("not an IP");
        return { country: { iso_code: "PT" } };
      },
    });
    expect(resolver.resolve("203.0.113.7")).toBe("PT");
    expect(resolver.resolve("bad")).toBe(NOT_PLACED);
    expect(resolver.resolve(undefined)).toBe(NOT_PLACED);
    expect(seen).toEqual(["203.0.113.7", "bad"]);

    const missing = new PlaceResolver("/nonexistent/dbip-city-lite.mmdb");
    expect(missing.resolve("203.0.113.7")).toBe(NOT_PLACED);
  });
});
