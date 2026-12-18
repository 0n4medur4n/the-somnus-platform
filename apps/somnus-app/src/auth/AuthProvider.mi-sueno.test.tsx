import "fake-indexeddb/auto";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openVault } from "../mi-sueno/runtime/vault.js";
import { MI_SUENO_DB_NAME, ownerHashOf } from "../mi-sueno/shared.js";
import { databaseNames, freshIndexedDB } from "../mi-sueno/testing/fakes.js";

/**
 * Sign-in and sign-out with the real Mi Sueño entry on an IndexedDB. The
 * existing AuthProvider tests (no IndexedDB in jsdom) run unchanged.
 */

const mocks = vi.hoisted(() => ({
  getMe: vi.fn(),
  logout: vi.fn(),
  firebaseSignOut: vi.fn(),
}));
vi.mock("../lib/edge.js", () => ({ edge: { getMe: mocks.getMe, logout: mocks.logout } }));
vi.mock("./firebase-auth.js", () => ({ firebaseSignOut: mocks.firebaseSignOut }));

const { AuthProvider } = await import("./AuthProvider.js");
const { useAuth } = await import("./useAuth.js");

function Probe() {
  const { state, logout } = useAuth();
  return (
    <div>
      <span data-testid="status">{state.status}</span>
      <button type="button" onClick={() => void logout()}>
        logout
      </button>
    </div>
  );
}

const ME = {
  user: { id: "u", email: "u@example.com", locale: "es", status: "active" },
  individualProfile: null,
  professionalProfile: null,
  account: { registrationRole: null, internalRoles: [], organizations: [] },
};

async function vaultOf(userId: string): Promise<void> {
  const vault = await openVault({
    ownerHash: await ownerHashOf(userId),
    writeKinds: new Set(["diary.entry"]),
  });
  await vault.enqueue("diary.entry", { n: 1 });
  vault.close();
}

async function signIn(): Promise<void> {
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
  await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("authenticated"));
}

async function signOut(): Promise<void> {
  await userEvent.click(screen.getByRole("button", { name: "logout" }));
  await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("unauthenticated"));
}

describe("AuthProvider and the Mi Sueño device copy", () => {
  beforeEach(() => {
    freshIndexedDB();
    for (const m of Object.values(mocks)) m.mockReset();
    mocks.getMe.mockResolvedValue(ME);
    mocks.logout.mockResolvedValue(undefined);
    mocks.firebaseSignOut.mockResolvedValue(undefined);
  });

  it("creates nothing on a device without Mi Sueño, signing in and out", async () => {
    await signIn();
    await signOut();
    expect(await databaseNames()).toEqual([]);
    expect(mocks.logout).toHaveBeenCalled();
    expect(mocks.firebaseSignOut).toHaveBeenCalled();
  });

  it("keeps the signed-in person's own data", async () => {
    await vaultOf("u");
    await signIn();
    // The check runs after sign-in without holding it up; give it time to finish.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await databaseNames()).toContain(MI_SUENO_DB_NAME);
  });

  it("wipes another person's data on sign-in", async () => {
    await vaultOf("someone-else");
    await signIn();
    await vi.waitFor(async () => expect(await databaseNames()).not.toContain(MI_SUENO_DB_NAME));
  });

  it("wipes the device copy on sign-out", async () => {
    await vaultOf("u");
    await signIn();
    await signOut();
    expect(await databaseNames()).not.toContain(MI_SUENO_DB_NAME);
  });

  it("signs out within the wipe's bound when another tab holds the database (addition B)", async () => {
    await vaultOf("u");
    await signIn();
    const stuck = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open(MI_SUENO_DB_NAME);
      request.onsuccess = () => {
        request.result.onversionchange = () => undefined; // a tab that never lets go
        resolve(request.result);
      };
    });
    const started = Date.now();
    await userEvent.click(screen.getByRole("button", { name: "logout" }));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("unauthenticated"), {
      timeout: 4_000,
    });
    expect(Date.now() - started).toBeLessThan(3_500);
    stuck.close();
  });
});
