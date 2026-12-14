import { existsSync, readFileSync } from "node:fs";
import { Injectable, Logger } from "@nestjs/common";
import { type CityResponse, Reader } from "mmdb-lib";

/**
 * Where a connection comes from, for the emergency numbers (ADR 0033, owner
 * decision 2026-12-06): the country, and in Spain the autonomous community, read
 * from the client's IP in a local database (IP Geolocation by DB-IP, CC BY 4.0,
 * built into the image). The IP never leaves this process, and is never logged
 * or stored: only the codes go on, to Morpheo, as `X-Somnus-Place`.
 *
 * An IP estimate is reliable for the country and fair for the region; a city is
 * not attempted. Anything that fails -- no database, a private address, an IP the
 * database does not know -- is "--" (not placed), never an error: the person then
 * gets 112, and the interview starts as always.
 */
export const NOT_PLACED = "--";
export const DEFAULT_GEOIP_DB_PATH = "/app/geoip/dbip-city-lite.mmdb";

/** The part of a database record this reads (a structural subset of mmdb-lib's CityResponse). */
type CityRecord = {
  country?: { iso_code?: string | undefined } | undefined;
  subdivisions?:
    | { iso_code?: string | undefined; names?: { en?: string | undefined } | undefined }[]
    | undefined;
};

/** DB-IP names Spain's communities in English, with no code: ISO 3166-2 by name. */
const SPANISH_REGIONS: [RegExp, string][] = [
  [/catalu|catalonia/, "ES-CT"],
  [/andalu/, "ES-AN"],
  [/madrid/, "ES-MD"],
  [/valencia/, "ES-VC"],
  [/basque|vasco|euskadi/, "ES-PV"],
  [/galicia/, "ES-GA"],
  [/leon/, "ES-CL"],
  [/mancha/, "ES-CM"],
  [/aragon/, "ES-AR"],
  [/navarr/, "ES-NC"],
  [/murcia/, "ES-MC"],
  [/asturias/, "ES-AS"],
  [/cantabria/, "ES-CB"],
  [/rioja/, "ES-RI"],
  [/extremadura/, "ES-EX"],
  [/balear/, "ES-IB"],
  [/canar/, "ES-CN"],
  [/ceuta/, "ES-CE"],
  [/melilla/, "ES-ML"],
];

function fold(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** The ISO 3166-2 code of a Spanish community from its name, or undefined. */
export function spanishRegion(name: string | undefined): string | undefined {
  if (!name) return undefined;
  const folded = fold(name);
  return SPANISH_REGIONS.find(([pattern]) => pattern.test(folded))?.[1];
}

/** "ES-CT", "FR" or "--" from a database record. */
export function placeOf(record: CityRecord | null | undefined): string {
  const country = record?.country?.iso_code?.toUpperCase();
  if (!country || !/^[A-Z]{2}$/.test(country)) return NOT_PLACED;
  if (country !== "ES") return country;
  const subdivision = record?.subdivisions?.[0];
  const region = subdivision?.iso_code
    ? `ES-${subdivision.iso_code.toUpperCase()}`
    : spanishRegion(subdivision?.names?.en);
  return region ?? country;
}

export type CityLookup = { get(ip: string): CityRecord | null };

@Injectable()
export class PlaceResolver {
  private readonly logger = new Logger(PlaceResolver.name);
  private reader: CityLookup | null | undefined;

  constructor(private readonly path: string = DEFAULT_GEOIP_DB_PATH) {}

  /** For tests: a lookup instead of the database file. */
  static withLookup(lookup: CityLookup): PlaceResolver {
    const resolver = new PlaceResolver();
    resolver.reader = lookup;
    return resolver;
  }

  /** The place of a client IP; "--" when it cannot be told. The IP is not kept. */
  resolve(ip: string | undefined): string {
    if (!ip) return NOT_PLACED;
    const reader = this.load();
    if (!reader) return NOT_PLACED;
    try {
      return placeOf(reader.get(ip));
    } catch {
      return NOT_PLACED;
    }
  }

  /** Loaded on the first interview, not at boot: most requests never need it. */
  private load(): CityLookup | null {
    if (this.reader !== undefined) return this.reader;
    try {
      if (!existsSync(this.path)) {
        this.logger.warn({ message: "geolocation database missing: every place is '--'" });
        this.reader = null;
      } else {
        const db = new Reader<CityResponse>(readFileSync(this.path));
        this.reader = { get: (ip: string): CityRecord | null => db.get(ip) };
      }
    } catch {
      this.logger.warn({ message: "geolocation database unreadable: every place is '--'" });
      this.reader = null;
    }
    return this.reader;
  }
}
