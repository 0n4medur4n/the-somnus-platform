import type { KidsStep } from "@somnus/api-contracts";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../../test/utils.js";
import { KidsStepView } from "./KidsInterview.js";

const ui = {
  absences: [{ id: "declined", label: "Prefiero no responder" }],
  maxLength: null,
  maxSelected: null,
  otherDetailMaxLength: null,
  step: null,
  fields: [],
} satisfies Omit<NonNullable<KidsStep["ui"]>, "component">;
const base = {
  kind: "ask",
  key: "diary",
  questionId: "diary",
  text: "¿Quieres registrar el sueño?",
  minimum: null,
  maximum: null,
  unit: null,
  extraction: null,
  allowAbsence: true,
} satisfies Partial<KidsStep>;

describe("Kids v0.6 question controls", () => {
  it("only shows the explicit options and states, even if a legacy absence flag is present", async () => {
    const onAnswer = vi.fn();
    renderWithProviders(
      <KidsStepView
        busy={false}
        onAnswer={onAnswer}
        step={{
          ...base,
          type: "bool",
          ui: { ...ui, component: "single_select" },
          options: [
            { id: "true", label: "Sí, quiero registrar el sueño" },
            { id: "false", label: "No, por ahora" },
          ],
        }}
      />,
    );
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Sí, quiero registrar el sueño",
      "No, por ahora",
      "Prefiero no responder",
    ]);
    expect(screen.queryByRole("button", { pressed: true })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "No, por ahora" }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ value: false });
  });

  it("requires a response to each required field and accepts a partial observation", async () => {
    const onAnswer = vi.fn();
    renderWithProviders(
      <KidsStepView
        busy={false}
        onAnswer={onAnswer}
        step={{
          ...base,
          key: "episode",
          questionId: "episode",
          type: "object",
          options: [],
          ui: {
            ...ui,
            component: "field_group",
            fields: [
              {
                id: "description",
                label: "Qué ocurrió",
                component: "textarea",
                required: true,
                absences: [],
                maxLength: 1500,
                minimum: null,
                units: [],
              },
              {
                id: "duration",
                label: "Cuánto duró",
                component: "quantity_unit",
                required: true,
                absences: [{ id: "not_observed", label: "No lo he observado" }],
                maxLength: null,
                minimum: 0,
                units: [{ id: "minutes", label: "minutos" }],
              },
            ],
          },
        }}
      />,
    );
    const proceed = screen.getByRole("button", { name: "Continuar" });
    expect(proceed).toBeDisabled();
    await userEvent.type(screen.getByRole("textbox", { name: "Qué ocurrió" }), "Se sentó");
    expect(proceed).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "No lo he observado" }));
    await userEvent.click(proceed);
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
      value: {
        description: { status: "known", value: "Se sentó" },
        duration: { status: "not_observed", value: null },
      },
    });
  });
});
