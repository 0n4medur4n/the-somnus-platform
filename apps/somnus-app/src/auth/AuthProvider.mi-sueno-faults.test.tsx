import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Mi Sueño must never break sign-in or sign-out (addition E): even a wipe or
 * an owner check that fails in ways they are written never to fail.
 */

const mocks = vi.hoisted(() => ({
  getMe: vi.fn(),
  logout: vi.fn(),
  firebaseSignOut: vi.fn(),
  wipe: vi.fn(),
  check: vi.fn(),
}));
vi.mock("../lib/edge.js", () => ({ edge: { getMe: mocks.getMe, logout: mocks.logout } }));
vi.mock("./firebase-auth.js", () => ({ firebaseSignOut: mocks.firebaseSignOut }));
vi.mock("../mi-sueno/entry.js", () => ({
  wipeMiSuenoDevice: mocks.wipe,
  checkMiSuenoOwner: mocks.check,
}));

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
  user: { id: "user-42", email: "u@example.com", locale: "es", status: "active" },
  individualProfile: null,
  professionalProfile: null,
  account: { registrationRole: null, internalRoles: [], organizations: [] },
};

function mount() {
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
}

describe("AuthProvider when Mi Sueño misbehaves", () => {
  beforeEach(() => {
    for (const m of Object.values(mocks)) m.mockReset();
    mocks.getMe.mockResolvedValue(ME);
    mocks.logout.mockResolvedValue(undefined);
    mocks.firebaseSignOut.mockResolvedValue(undefined);
    mocks.wipe.mockResolvedValue("deleted");
    mocks.check.mockResolvedValue("absent");
  });

  it("checks the owner with the signed-in user's id, after sign-in", async () => {
    mount();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("authenticated"));
    expect(mocks.check).toHaveBeenCalledWith("user-42");
  });

  it("does not check anyone when there is no user", async () => {
    const { ApiRequestError } = await import("../lib/api.js");
    mocks.getMe.mockRejectedValue(new ApiRequestError(401, "UNAUTHENTICATED", "no session"));
    mount();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("unauthenticated"));
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it("stays signed in when the owner check rejects", async () => {
    mocks.check.mockRejectedValue(new Error("boom"));
    mount();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("authenticated"));
  });

  it("stays signed in when the owner check throws before returning", async () => {
    mocks.check.mockImplementation(() => {
      throw new Error("boom");
    });
    mount();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("authenticated"));
  });

  it("does not wait for the owner check to finish signing in", async () => {
    mocks.check.mockReturnValue(new Promise(() => undefined));
    mount();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("authenticated"));
  });

  it("signs out after both sides, then wipes the device copy", async () => {
    const order: string[] = [];
    mocks.logout.mockImplementation(async () => order.push("edge"));
    mocks.firebaseSignOut.mockImplementation(async () => order.push("firebase"));
    mocks.wipe.mockImplementation(async () => order.push("wipe"));
    mount();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("authenticated"));
    await userEvent.click(screen.getByRole("button", { name: "logout" }));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("unauthenticated"));
    expect(order).toEqual(["edge", "firebase", "wipe"]);
  });

  it.each([
    ["rejects", () => mocks.wipe.mockRejectedValue(new Error("boom"))],
    [
      "throws before returning",
      () =>
        mocks.wipe.mockImplementation(() => {
          throw new Error("boom");
        }),
    ],
  ])("still signs out when the wipe %s", async (_label, arrange) => {
    arrange();
    mount();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("authenticated"));
    await userEvent.click(screen.getByRole("button", { name: "logout" }));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("unauthenticated"));
    expect(mocks.logout).toHaveBeenCalled();
    expect(mocks.firebaseSignOut).toHaveBeenCalled();
  });
});
