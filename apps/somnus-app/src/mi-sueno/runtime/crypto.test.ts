import { MiSuenoDeviceSecretSchema, MiSuenoUuidSchema } from "@somnus/api-contracts";
import { describe, expect, it, vi } from "vitest";
import { ownerHashOf } from "../shared.js";
import { latin1 } from "../testing/fakes.js";
import { createVaultKey, seal, unseal } from "./crypto.js";
import { newDeviceId, newDeviceSecret, newIdempotencyKey } from "./device.js";

const AT = { store: "outbox", id: "rid-1", owner: "owner-a" };

describe("Mi Sueño sealing", () => {
  it("round-trips a JSON value", async () => {
    const key = await createVaultKey();
    const value = { kind: "diary.entry", payload: { minutes: 42, note: "árbol" } };
    expect(await unseal(key, AT, await seal(key, AT, value))).toEqual(value);
  });

  it("makes a key whose bytes no script can read", async () => {
    const key = await createVaultKey();
    expect(key.extractable).toBe(false);
    expect(key.algorithm).toMatchObject({ name: "AES-GCM", length: 256 });
    expect(key.usages.sort()).toEqual(["decrypt", "encrypt"]);
    await expect(crypto.subtle.exportKey("raw", key)).rejects.toThrow();
  });

  it("keeps nothing of the value in the clear and never reuses an IV", async () => {
    const key = await createVaultKey();
    const a = await seal(key, AT, { secret: "SENTINEL-TEXT" });
    const b = await seal(key, AT, { secret: "SENTINEL-TEXT" });
    expect(a.iv).toHaveLength(12);
    expect(latin1(a.iv)).not.toBe(latin1(b.iv));
    expect(latin1(a.ct)).not.toContain("SENTINEL");
    expect(latin1(a.ct)).not.toBe(latin1(b.ct));
  });

  it.each([
    ["another store", { ...AT, store: "secure" }],
    ["another record", { ...AT, id: "rid-2" }],
    ["another owner", { ...AT, owner: "owner-b" }],
  ])("refuses to open a value moved to %s", async (_label, elsewhere) => {
    const key = await createVaultKey();
    const sealed = await seal(key, AT, { a: 1 });
    await expect(unseal(key, elsewhere, sealed)).rejects.toThrow();
  });

  it("refuses altered bytes and a different key", async () => {
    const key = await createVaultKey();
    const sealed = await seal(key, AT, { a: 1 });
    const altered = new Uint8Array(sealed.ct.slice(0));
    altered[0] = (altered[0] ?? 0) ^ 0xff;
    await expect(unseal(key, AT, { iv: sealed.iv, ct: altered.buffer })).rejects.toThrow();
    await expect(unseal(await createVaultKey(), AT, sealed)).rejects.toThrow();
  });
});

describe("Mi Sueño owner hash", () => {
  it("is the SHA-256 of the user id in lowercase hex, never the id", async () => {
    // printf 'user-123' | sha256sum
    expect(await ownerHashOf("user-123")).toBe(
      "fcdec6df4d44dbc637c7c5b58efface52a7f8a88535423430255be0bb89bedd8",
    );
    expect(await ownerHashOf("user-123")).not.toContain("user-123");
    expect(await ownerHashOf("user-124")).not.toBe(await ownerHashOf("user-123"));
  });
});

describe("Mi Sueño device identity", () => {
  it("makes a 32-byte secret in base64url the contract accepts, different every time", () => {
    const secrets = new Set(Array.from({ length: 200 }, () => newDeviceSecret()));
    expect(secrets.size).toBe(200);
    for (const secret of secrets) {
      expect(secret).toHaveLength(43);
      expect(MiSuenoDeviceSecretSchema.safeParse(secret).success).toBe(true);
      expect(atob(secret.replace(/-/g, "+").replace(/_/g, "/"))).toHaveLength(32);
    }
  });

  it("takes the secret from the browser's CSPRNG, all 32 bytes of it", () => {
    const spy = vi
      .spyOn(crypto, "getRandomValues")
      .mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
        const bytes = array as unknown as Uint8Array;
        for (let i = 0; i < bytes.length; i += 1) bytes[i] = 0xfb;
        return array;
      });
    const random = vi.spyOn(Math, "random");
    // 32 bytes of 0xfb in base64url
    expect(newDeviceSecret()).toBe("-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_s");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(random).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("makes lowercase UUIDv4 device ids and idempotency keys", () => {
    for (const id of [newDeviceId(), newIdempotencyKey()]) {
      expect(MiSuenoUuidSchema.safeParse(id).success).toBe(true);
    }
    expect(newIdempotencyKey()).not.toBe(newIdempotencyKey());
  });
});
