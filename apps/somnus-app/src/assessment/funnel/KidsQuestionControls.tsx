import type { KidsAnswerRequest, KidsOption, KidsStep } from "@somnus/api-contracts";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button.js";

export type KidsReply = Omit<KidsAnswerRequest, "key" | "revision">;
type Ui = NonNullable<KidsStep["ui"]>;
type Field = Ui["fields"][number];
type FieldValue = {
  status: "known" | "unknown" | "declined" | "not_observed";
  value: string | { quantity: number; unit: string } | null;
};

const fieldClass = "rounded-lg border border-somnus-muted/40 bg-somnus-surface px-3 py-2.5";

export function KidsQuestionControls({
  step,
  ui,
  busy,
  onAnswer,
}: {
  step: KidsStep;
  ui: Ui;
  busy: boolean;
  onAnswer: (body: KidsReply) => void;
}) {
  const { t } = useTranslation();
  const [raw, setRaw] = useState("");
  const [minor, setMinor] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [detail, setDetail] = useState("");
  const [fields, setFields] = useState<Record<string, FieldValue>>({});
  const [pendingFields, setPendingFields] = useState<Record<string, boolean>>({});

  function choose(option: KidsOption) {
    if (ui.component === "single_select") {
      if (ui.otherDetailMaxLength && option.id === "other") setSelected(["other"]);
      else onAnswer({ value: step.type === "bool" ? option.id === "true" : option.id });
      return;
    }
    if (selected.includes(option.id)) {
      setSelected(selected.filter((id) => id !== option.id));
      return;
    }
    if (option.exclusive) {
      setSelected([option.id]);
      return;
    }
    const compatible = selected.filter(
      (id) => !step.options.some((entry) => entry.id === id && entry.exclusive),
    );
    if (ui.maxSelected === null || compatible.length < ui.maxSelected) {
      setSelected([...compatible, option.id]);
    }
  }

  const isSelection = ui.component === "single_select" || ui.component === "multi_select";
  const hasDetail = ui.otherDetailMaxLength !== null && selected.includes("other");
  if (isSelection) {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-3">
          {step.options.map((option) => (
            <Button
              key={option.id}
              variant={selected.includes(option.id) ? "primary" : "secondary"}
              aria-pressed={
                ui.component === "multi_select" || ui.otherDetailMaxLength !== null
                  ? selected.includes(option.id)
                  : undefined
              }
              disabled={busy}
              onClick={() => choose(option)}
            >
              {option.label}
            </Button>
          ))}
        </div>
        {hasDetail ? (
          <label className="flex flex-col gap-1">
            {t("kids.controls.otherDetail")}
            <textarea
              className={fieldClass}
              maxLength={ui.otherDetailMaxLength ?? undefined}
              value={detail}
              onChange={(event) => setDetail(event.target.value)}
            />
          </label>
        ) : null}
        {ui.component === "multi_select" || hasDetail ? (
          <div>
            <Button
              disabled={busy || selected.length === 0}
              onClick={() =>
                onAnswer({
                  value: ui.component === "multi_select" ? selected : selected[0],
                  ...(hasDetail && detail.trim() ? { detail: detail.trim() } : {}),
                })
              }
            >
              {t("kids.actions.continue")}
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  const grouped = ui.component === "field_group";
  const duration = ui.component === "duration";
  const age = ui.component === "age_years_months";
  const paired = duration || age;
  const numeric = ui.component === "number" || ui.component === "integer";
  const groupReady =
    Object.keys(fields).length > 0 &&
    ui.fields.every(
      (field) => !pendingFields[field.id] && (!field.required || fields[field.id] !== undefined),
    );
  const minutes = Number(raw) * (age ? 12 : 60) + Number(minor);
  const canSend = grouped
    ? groupReady
    : paired
      ? (age ? raw !== "" && minor !== "" : raw !== "" || minor !== "") &&
        minutes <= (step.maximum ?? Infinity)
      : raw.trim() !== "";
  const mainLabel = t(age ? "kids.controls.years" : "kids.controls.hours");
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSend && !busy)
          onAnswer({
            value: grouped ? fields : paired ? minutes : numeric ? Number(raw) : raw.trim(),
          });
      }}
    >
      {grouped ? (
        ui.fields.map((field) => (
          <StructuredField
            key={field.id}
            field={field}
            busy={busy}
            save={(value, incomplete) => {
              setPendingFields((current) => ({ ...current, [field.id]: incomplete }));
              setFields((current) => {
                const next = { ...current };
                if (value) next[field.id] = value;
                else delete next[field.id];
                return next;
              });
            }}
          />
        ))
      ) : paired ? (
        <div className="flex flex-wrap gap-3">
          <label className="flex flex-col gap-1">
            {mainLabel}
            <input
              className={fieldClass}
              type="number"
              min={0}
              max={age ? 150 : 24}
              value={raw}
              onChange={(event) => setRaw(event.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1">
            {t(age ? "kids.controls.months" : "kids.controls.minutes")}
            <input
              className={fieldClass}
              type="number"
              min={0}
              max={age ? 11 : 59}
              value={minor}
              onChange={(event) => setMinor(event.target.value)}
            />
          </label>
        </div>
      ) : ui.component === "textarea" ? (
        <textarea
          aria-label={step.text}
          className={fieldClass}
          rows={4}
          maxLength={ui.maxLength ?? undefined}
          value={raw}
          onChange={(event) => setRaw(event.target.value)}
        />
      ) : (
        <input
          aria-label={step.text}
          className={fieldClass}
          type={numeric ? "number" : "time"}
          min={step.minimum ?? undefined}
          max={step.maximum ?? undefined}
          step={ui.step ?? undefined}
          value={raw}
          onChange={(event) => setRaw(event.target.value)}
        />
      )}
      <div>
        <Button type="submit" disabled={busy || !canSend}>
          {t("kids.actions.continue")}
        </Button>
      </div>
    </form>
  );
}

function StructuredField({
  field,
  busy,
  save,
}: {
  field: Field;
  busy: boolean;
  save: (value: FieldValue | null, incomplete: boolean) => void;
}) {
  const id = useId();
  const { t } = useTranslation();
  const [raw, setRaw] = useState("");
  const [unit, setUnit] = useState("");
  const [absence, setAbsence] = useState<FieldValue["status"] | null>(null);

  function update(text: string, units: string) {
    setRaw(text);
    setUnit(units);
    setAbsence(null);
    if (field.component === "quantity_unit") {
      const quantity = Number(text);
      const filled =
        text !== "" &&
        units !== "" &&
        Number.isInteger(quantity) &&
        quantity >= (field.minimum ?? 0);
      save(
        filled ? { status: "known", value: { quantity, unit: units } } : null,
        !filled && (text !== "" || units !== ""),
      );
    } else {
      save(text.trim() ? { status: "known", value: text.trim() } : null, false);
    }
  }

  return (
    <fieldset className="flex flex-col gap-2">
      <legend>{field.label}</legend>
      {field.component === "textarea" ? (
        <textarea
          aria-label={field.label}
          className={fieldClass}
          maxLength={field.maxLength ?? undefined}
          value={raw}
          onChange={(event) => update(event.target.value, unit)}
        />
      ) : (
        <input
          aria-label={field.label}
          className={fieldClass}
          type={field.component === "time" ? "time" : "number"}
          min={field.minimum ?? undefined}
          value={raw}
          onChange={(event) => update(event.target.value, unit)}
        />
      )}
      {field.units.length > 0 ? (
        <label htmlFor={id} className="flex flex-col gap-1">
          {t("kids.controls.unit")}
          <select
            id={id}
            className={fieldClass}
            value={unit}
            onChange={(event) => update(raw, event.target.value)}
          >
            <option value="" />
            {field.units.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {field.absences.map((option) => (
          <Button
            key={option.id}
            type="button"
            variant={absence === option.id ? "primary" : "secondary"}
            aria-pressed={absence === option.id}
            disabled={busy}
            onClick={() => {
              setRaw("");
              setUnit("");
              setAbsence(option.id);
              save({ status: option.id, value: null }, false);
            }}
          >
            {option.label}
          </Button>
        ))}
      </div>
    </fieldset>
  );
}
