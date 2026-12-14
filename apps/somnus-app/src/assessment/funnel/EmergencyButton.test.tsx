import type { FunnelEmergency } from "@somnus/api-contracts";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { i18n, renderWithProviders } from "../../test/utils.js";
import { EmergencyButton, isSafetyQuestion } from "./EmergencyButton.js";

const es = i18n.getFixedT("es");

const CATALONIA: FunnelEmergency = {
  known: true,
  country: "ES",
  region: "ES-CT",
  contacts: [
    { number: "112", kind: "emergency", label: "Emergencias" },
    { number: "061", kind: "health", label: "061 CatSalut Respon" },
    { number: "024", kind: "crisis", label: "Línea 024" },
  ],
};

beforeEach(async () => {
  await i18n.changeLanguage("es");
});

async function open() {
  const user = userEvent.setup();
  await user.click(screen.getByTestId("emergency-button"));
  return screen.getByTestId("emergency-panel");
}

describe("EmergencyButton (ADR 0033)", () => {
  it("opens the place's numbers, each one a call", async () => {
    renderWithProviders(<EmergencyButton emergency={CATALONIA} />);
    expect(screen.getByTestId("emergency-button")).toHaveAttribute("aria-expanded", "false");
    const panel = await open();
    const links = within(panel).getAllByRole("link", { name: /Llamar al/ });
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "tel:112",
      "tel:061",
      "tel:024",
    ]);
    expect(links[1]).toHaveAccessibleName("Llamar al 061: 061 CatSalut Respon");
    expect(within(panel).getByTestId("emergency-place")).toHaveTextContent("España");
    expect(within(panel).getByRole("link", { name: "IP Geolocation by DB-IP" })).toHaveAttribute(
      "href",
      "https://db-ip.com",
    );
  });

  it("says so when the place could not be told, and gives 112", async () => {
    renderWithProviders(
      <EmergencyButton
        emergency={{
          known: false,
          country: null,
          region: null,
          contacts: [{ number: "112", kind: "emergency", label: "Emergencias" }],
        }}
      />,
    );
    const panel = await open();
    expect(within(panel).getAllByRole("link", { name: /Llamar al/ })).toHaveLength(1);
    expect(within(panel).getByTestId("emergency-place")).toHaveTextContent(
      es("funnel.emergency.unknown"),
    );
  });

  it("gives 112 when morpheo sends no numbers (an older morpheo)", async () => {
    renderWithProviders(<EmergencyButton emergency={undefined} />);
    const panel = await open();
    const link = within(panel).getByRole("link", { name: /Llamar al/ });
    expect(link).toHaveAttribute("href", "tel:112");
    expect(link).toHaveAccessibleName(`Llamar al 112: ${es("funnel.emergency.fallbackLabel")}`);
  });

  it("is full width and says what it is on the safety questions", () => {
    renderWithProviders(<EmergencyButton emergency={CATALONIA} prominent />);
    expect(screen.getByTestId("emergency-button")).toHaveTextContent(
      es("funnel.emergency.buttonLong"),
    );
  });

  it("knows the safety questions by their engine id", () => {
    expect(["S1", "S2", "S3", "S4"].every(isSafetyQuestion)).toBe(true);
    expect(["S5", "SEX", "Q01", "S1@end"].some(isSafetyQuestion)).toBe(false);
    expect(isSafetyQuestion(undefined)).toBe(false);
  });
});
