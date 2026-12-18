import type { KidsDiaryEntry, KidsDiaryState } from "@somnus/api-contracts";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button.js";
import { edge } from "../../lib/edge.js";

const TIMES = ["bed", "attempt", "onset", "finalWake", "rise"] as const;
const NOTES = [
  "feeds",
  "help",
  "breathing",
  "events",
  "illness",
  "medication",
  "mood",
  "sleepiness",
] as const;
const OBSERVERS = ["mother", "father", "guardian", "other"] as const;
const DAY_TYPES = ["school", "free", "atypical"] as const;
const control = "rounded-lg border border-somnus-muted/40 bg-somnus-surface px-3 py-2";
type Range = { start: string; end: string };
type RangeDraft = Range & { id: number };

function localClock(value: string | null | undefined): string {
  return value?.slice(0, 16) ?? "";
}

function withOffset(value: string, timezone: string): string {
  const format = new Intl.DateTimeFormat("en", { timeZone: timezone, timeZoneName: "longOffset" });
  const localAsUtc = Date.parse(`${value}:00Z`);
  function offsetAt(instant: Date): string {
    return (
      format
        .formatToParts(instant)
        .find((part) => part.type === "timeZoneName")
        ?.value.slice(3) || "+00:00"
    );
  }
  const first = offsetAt(new Date(localAsUtc));
  const actual = offsetAt(new Date(`${value}:00${first}`));
  return `${value}:00${actual}`;
}

export function KidsDiary({ sessionId, onBack }: { sessionId: string; onBack: () => void }) {
  const { t } = useTranslation();
  const [diary, setDiary] = useState<KidsDiaryState | null>(null);
  const [editing, setEditing] = useState<KidsDiaryEntry | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    edge.getKidsDiary(sessionId).then(
      (state) => {
        if (active) setDiary(state);
      },
      () => {
        if (active) setError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [sessionId, attempt]);
  return (
    <section className="kids-card flex flex-col gap-5 rounded-2xl bg-somnus-surface/40 p-5 sm:p-7">
      <h2 className="text-xl font-semibold">{t("kids.diary.title")}</h2>
      {error ? (
        <div role="alert">
          <p>{t("kids.errors.generic")}</p>
          <Button
            variant="secondary"
            onClick={() => {
              setError(false);
              setAttempt(attempt + 1);
            }}
          >
            {t("kids.diary.retry")}
          </Button>
        </div>
      ) : null}
      {diary ? (
        <>
          <p role="status">
            {t("kids.diary.progress", {
              valid: diary.review.validDays,
              total: diary.review.targetDays,
            })}{" "}
            {t(`kids.diary.${diary.review.status}`)}
          </p>
          {diary.entries.length > 0 ? <DiaryMetrics review={diary.review} /> : null}
          {diary.entries.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {diary.entries.map((entry) => (
                <Button key={entry.localDate} variant="secondary" onClick={() => setEditing(entry)}>
                  {entry.localDate}
                </Button>
              ))}
              {editing ? (
                <Button variant="secondary" onClick={() => setEditing(null)}>
                  {t("kids.diary.new")}
                </Button>
              ) : null}
            </div>
          ) : null}
          <DiaryForm
            key={editing?.localDate ?? "new"}
            entry={editing}
            save={async (entry) => {
              const state = await edge.recordKidsDiary(sessionId, entry);
              setDiary(state);
              setEditing(state.entries.find((day) => day.localDate === entry.localDate) ?? null);
            }}
          />
        </>
      ) : null}
      <div>
        <Button variant="secondary" onClick={onBack}>
          {t("kids.actions.back")}
        </Button>
      </div>
    </section>
  );
}

function DiaryMetrics({ review }: { review: KidsDiaryState["review"] }) {
  const { t, i18n } = useTranslation();
  const format = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 });
  const columns = [
    ["mean", "meanMinutes"],
    ["median", "medianMinutes"],
    ["min", "minimumMinutes"],
    ["max", "maximumMinutes"],
    ["schoolMean", "schoolMeanMinutes"],
    ["freeMean", "freeMeanMinutes"],
  ] as const;
  return (
    <details>
      <summary>{t("kids.diary.metrics")}</summary>
      <div className="overflow-x-auto">
        <table className="mt-2 text-sm [&_td]:p-2 [&_th]:p-2">
          <thead>
            <tr>
              <th scope="col">{t("kids.diary.metric")}</th>
              <th scope="col">{t("kids.diary.coverage")}</th>
              {columns.map(([label]) => (
                <th key={label} scope="col">
                  {t(`kids.diary.${label}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(["night", "naps", "total"] as const).map((metric) => (
              <tr key={metric}>
                <th scope="row">{t(`kids.diary.${metric}`)}</th>
                <td>
                  {review[metric].observedDays} / {review[metric].recordedDays}
                </td>
                {columns.map(([, key]) => {
                  const value = review[metric][key];
                  return <td key={key}>{value === null ? "—" : format.format(value)}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function DiaryForm({
  entry,
  save,
}: {
  entry: KidsDiaryEntry | null;
  save: (entry: KidsDiaryEntry) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [date, setDate] = useState(entry?.localDate ?? "");
  const [dayType, setDayType] = useState<KidsDiaryEntry["dayType"] | "">(entry?.dayType ?? "");
  const [observer, setObserver] = useState<KidsDiaryEntry["observer"] | "">(entry?.observer ?? "");
  const [times, setTimes] = useState(() =>
    Object.fromEntries(TIMES.map((key) => [key, localClock(entry?.[key])])),
  );
  const [notes, setNotes] = useState(entry?.notes ?? {});
  const [wake, setWake] = useState<Range[] | null>(
    entry?.wakeIntervals?.map((range) => ({
      start: localClock(range.start),
      end: localClock(range.end),
    })) ?? null,
  );
  const [nap, setNap] = useState<Range[] | null>(
    entry?.napIntervals?.map((range) => ({
      start: localClock(range.start),
      end: localClock(range.end),
    })) ?? null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const timezone = entry?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const completeIntervals = [wake, nap].every(
    (intervals) => !intervals || intervals.every((interval) => interval.start && interval.end),
  );

  async function submit() {
    if (!date || !dayType || !observer || !completeIntervals || busy) return;
    const clock = (key: (typeof TIMES)[number]) => {
      const current = times[key];
      if (!current) return null;
      return entry && current === localClock(entry[key])
        ? entry[key]
        : withOffset(current, timezone);
    };
    const serialize = (ranges: Range[] | null, original: Range[] | null | undefined) =>
      ranges?.map(({ start, end }, index) => {
        const previous = original?.[index];
        return {
          start:
            previous && start === localClock(previous.start)
              ? previous.start
              : withOffset(start, timezone),
          end:
            previous && end === localClock(previous.end) ? previous.end : withOffset(end, timezone),
        };
      }) ?? null;
    setBusy(true);
    setError(false);
    try {
      await save({
        localDate: date,
        timezone,
        dayType,
        observer,
        bed: clock("bed"),
        attempt: clock("attempt"),
        onset: clock("onset"),
        finalWake: clock("finalWake"),
        rise: clock("rise"),
        wakeIntervals: serialize(wake, entry?.wakeIntervals),
        napIntervals: serialize(nap, entry?.napIntervals),
        notes: Object.fromEntries(
          Object.entries(notes)
            .map(([key, value]) => [key, value.trim()])
            .filter(([, value]) => value),
        ),
      });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          {t("kids.diary.date")}
          <input
            type="date"
            disabled={entry !== null}
            required
            className={control}
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
        </label>
        <p>{t("kids.diary.timezone", { timezone })}</p>
        <label className="flex flex-col gap-1">
          {t("kids.diary.observer")}
          <select
            required
            className={control}
            value={observer}
            onChange={(event) => setObserver(event.target.value as typeof observer)}
          >
            <option value="" />
            {OBSERVERS.map((id) => (
              <option key={id} value={id}>
                {t(`kids.diary.${id}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          {t("kids.diary.dayType")}
          <select
            required
            className={control}
            value={dayType}
            onChange={(event) => setDayType(event.target.value as typeof dayType)}
          >
            <option value="" />
            {DAY_TYPES.map((id) => (
              <option key={id} value={id}>
                {t(`kids.diary.${id}`)}
              </option>
            ))}
          </select>
        </label>
        {TIMES.map((id) => (
          <label key={id} className="flex flex-col gap-1">
            {t(`kids.diary.${id}`)}
            <input
              type="datetime-local"
              className={control}
              value={times[id] ?? ""}
              onChange={(event) => setTimes({ ...times, [id]: event.target.value })}
            />
          </label>
        ))}
      </div>
      <DiaryIntervals label={t("kids.diary.wake")} initial={wake} change={setWake} />
      <DiaryIntervals label={t("kids.diary.naps")} initial={nap} change={setNap} />
      <details>
        <summary>{t("kids.diary.notes")}</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {NOTES.map((id) => (
            <label key={id} className="flex flex-col gap-1">
              {t(`kids.diary.${id}`)}
              <textarea
                rows={2}
                maxLength={500}
                className={control}
                value={notes[id] ?? ""}
                onChange={(event) => setNotes({ ...notes, [id]: event.target.value })}
              />
            </label>
          ))}
        </div>
      </details>
      {error ? <p role="alert">{t("kids.diary.invalid")}</p> : null}
      <div>
        <Button
          type="submit"
          disabled={busy || !date || !dayType || !observer || !completeIntervals}
        >
          {t("kids.diary.save")}
        </Button>
      </div>
    </form>
  );
}

function DiaryIntervals({
  label,
  initial,
  change,
}: {
  label: string;
  initial: Range[] | null;
  change: (intervals: Range[] | null) => void;
}) {
  const { t } = useTranslation();
  const [ranges, setRanges] = useState<RangeDraft[] | null>(
    () => initial?.map((range, id) => ({ ...range, id })) ?? null,
  );
  const [nextId, setNextId] = useState(initial?.length ?? 0);
  function update(next: RangeDraft[] | null) {
    setRanges(next);
    change(next?.map(({ start, end }) => ({ start, end })) ?? null);
  }
  return (
    <fieldset className="flex flex-col gap-2">
      <legend>{label}</legend>
      {ranges?.map((range) => (
        <div key={range.id} className="flex flex-wrap items-end gap-2">
          {(["start", "end"] as const).map((field) => (
            <label key={field} className="flex flex-col gap-1">
              {t(`kids.diary.${field}`)}
              <input
                type="datetime-local"
                className={control}
                value={range[field]}
                onChange={(event) =>
                  update(
                    ranges.map((item) =>
                      item.id === range.id ? { ...item, [field]: event.target.value } : item,
                    ),
                  )
                }
              />
            </label>
          ))}
          <Button
            variant="secondary"
            onClick={() => {
              const rest = ranges.filter((item) => item.id !== range.id);
              update(rest.length ? rest : null);
            }}
          >
            {t("kids.diary.remove")}
          </Button>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          disabled={(ranges?.length ?? 0) >= 20}
          onClick={() => {
            update([...(ranges ?? []), { id: nextId, start: "", end: "" }]);
            setNextId(nextId + 1);
          }}
        >
          {t("kids.diary.add")}
        </Button>
        <Button
          variant={ranges?.length === 0 ? "primary" : "secondary"}
          aria-pressed={ranges?.length === 0}
          onClick={() => update([])}
        >
          {t("kids.diary.none")}
        </Button>
        <Button variant="secondary" onClick={() => update(null)}>
          {t("kids.actions.unknown")}
        </Button>
      </div>
    </fieldset>
  );
}
