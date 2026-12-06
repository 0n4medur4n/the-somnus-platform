// Fetches the IP-to-place database for the emergency numbers (ADR 0033) at image
// build time: DB-IP's free "IP to City Lite", CC BY 4.0 -- attribution
// "IP Geolocation by DB-IP" (https://db-ip.com), shown wherever the numbers are.
//
// usage: node fetch-geoip.mjs <output.mmdb>
//
// DB-IP publishes one file a month; early in a month it may not be out yet, so
// the previous month is the fallback. The build fails if neither downloads or the
// file is not a MaxMind-format database: an edge without it would still run, but
// every person would get 112 alone, and that should not ship by accident.
import { closeSync, createWriteStream, openSync, readSync, statSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";

const out = process.argv[2];
if (!out) {
  console.error("usage: node fetch-geoip.mjs <output.mmdb>");
  process.exit(2);
}

const MIN_BYTES = 50 * 1024 * 1024;
const METADATA_MARKER = Buffer.from([0xab, 0xcd, 0xef, ...Buffer.from("MaxMind.com")]);

function month(offset) {
  const now = new Date();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function looksLikeMmdb(path) {
  const size = statSync(path).size;
  if (size < MIN_BYTES) return false;
  // The metadata section sits in the last 128 KiB, after a fixed marker.
  const tail = Buffer.alloc(Math.min(size, 128 * 1024));
  const fd = openSync(path, "r");
  try {
    readSync(fd, tail, 0, tail.length, size - tail.length);
  } finally {
    closeSync(fd);
  }
  return tail.includes(METADATA_MARKER);
}

for (const offset of [0, 1]) {
  const url = `https://download.db-ip.com/free/dbip-city-lite-${month(offset)}.mmdb.gz`;
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    console.warn(`${url}: HTTP ${response.status}`);
    continue;
  }
  await pipeline(Readable.fromWeb(response.body), createGunzip(), createWriteStream(out));
  if (!looksLikeMmdb(out)) {
    console.error(`${url}: not a MaxMind-format database`);
    process.exit(1);
  }
  process.stdout.write(`${url} -> ${out} (${statSync(out).size} bytes)\n`);
  process.exit(0);
}
console.error("no DB-IP City Lite database could be downloaded");
process.exit(1);
