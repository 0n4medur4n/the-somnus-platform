import {
  FUNNEL_SEXES,
  type FunnelPhase,
  KIDS_RESPONDENTS,
  type KidsCreateRequest,
  type KidsDecision,
  type KidsState,
  type KidsStep,
  type SupportedLocale,
} from "@somnus/api-contracts";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button.js";
import { ChoiceCard } from "../../components/ChoiceCard.js";
import { ApiRequestError } from "../../lib/api.js";
import { edge } from "../../lib/edge.js";
import { FunnelProgress } from "./FunnelProgress.js";
import { KidsDiary } from "./KidsDiary.js";
import { KidsQuestionControls, type KidsReply } from "./KidsQuestionControls.js";

const STORAGE_KEY = "somnus.kids.session";
/** Who answers for the child. Every option is an adult authorised to answer. */
type Respondent = (typeof KIDS_RESPONDENTS)[number];

export function storedKidsSession(): string | null {
  try {
    return window.sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function store(sessionId: string | null): void {
  try {
    if (sessionId) window.sessionStorage.setItem(STORAGE_KEY, sessionId);
    else window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* the interview simply does not survive a reload */
  }
}

/** The teal band and the word Kids, on every screen of this interview. */
export function KidsBanner() {
  const { t } = useTranslation();
  return (
    <div className="kids-banner" role="note">
      <strong>{t("kids.badge")}</strong>
      <span>{t("kids.urgent")}</span>
    </div>
  );
}

/** Keep versioned intake and protection stages in the order served by Kids. */
function kidsPhase(
  step: KidsStep | null,
  stage: string | null,
  started: boolean,
): FunnelPhase | "result" {
  if (!started) return "start";
  if (step === null) return "result";
  if (stage === "ENTRY" && !step.key.startsWith("recheck:")) return "start";
  const id = step.questionId;
  if (id === "danger" || id === "today" || id === "safe") return "protection";
  if (
    id === "confirm" ||
    id === "summary" ||
    id === "revise" ||
    step.kind === "confirm_extraction" ||
    step.kind === "info"
  ) {
    return "closing";
  }
  if (stage === "DIARY" || stage === "ACTION" || stage === "END") return "closing";
  if (stage === "F0" || stage === null) return "start";
  if (stage === "L" || stage === "BISQ" || stage === "BEARS") return "story";
  return "branches";
}

/**
 * The guardian's interview. Months refine the age for children under three;
 * the child's sex and who is answering complete the start screen. Choosing who
 * answers is the guardian confirmation, so it is asked once. "Back" from the
 * start screen returns to the age question (`onBack`).
 */
export function KidsInterview({
  years,
  locale,
  onExit,
  onBack,
}: {
  years: number | null;
  locale: SupportedLocale;
  onExit: () => void;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const [interview, setInterview] = useState<KidsState | null>(null);
  const [booting, setBooting] = useState(storedKidsSession() !== null);
  const needsMonths = years !== null && years < 3;
  const [months, setMonths] = useState("");
  const [ageComplete, setAgeComplete] = useState(!needsMonths);
  const [childSex, setChildSex] = useState<NonNullable<KidsCreateRequest["childSex"]> | null>(null);
  const [respondent, setRespondent] = useState<Respondent | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const extraMonths = needsMonths ? Number(months) : 0;
  const hasAge =
    years !== null &&
    (!needsMonths ||
      (months !== "" && Number.isInteger(extraMonths) && extraMonths >= 0 && extraMonths <= 11));

  const apply = useCallback((state: KidsState) => {
    setInterview(state);
    store(state.sessionId);
    setError(null);
  }, []);

  useEffect(() => {
    const stored = storedKidsSession();
    if (!stored) {
      setBooting(false);
      return;
    }
    let cancelled = false;
    edge
      .getKids(stored, locale)
      .then((state) => {
        if (!cancelled) apply(state);
      })
      .catch(() => {
        if (!cancelled) store(null);
      })
      .finally(() => {
        if (!cancelled) setBooting(false);
      });
    return () => {
      cancelled = true;
    };
  }, [apply, locale]);

  async function start() {
    if (years === null || !hasAge || childSex === null || respondent === null) return;
    setBusy(true);
    setError(null);
    try {
      apply(
        await edge.startKids({
          consentGiven: true,
          guardianConfirmed: true,
          ageMonths: years * 12 + extraMonths,
          childSex,
          respondent,
          locale,
        }),
      );
    } catch (caught) {
      setError(reasonOf(caught));
    } finally {
      setBusy(false);
    }
  }

  async function send(body: Omit<Parameters<typeof edge.answerKids>[1], "key" | "revision">) {
    if (!interview?.step) return;
    setBusy(true);
    setError(null);
    try {
      apply(
        await edge.answerKids(
          interview.sessionId,
          { key: interview.step.key, revision: interview.revision, ...body },
          locale,
        ),
      );
    } catch (caught) {
      setError(reasonOf(caught));
    } finally {
      setBusy(false);
    }
  }

  async function back() {
    if (!interview?.step) return;
    const current = interview.step.key;
    setBusy(true);
    setError(null);
    try {
      const state = await edge.backKids(interview.sessionId, locale);
      if (state.step?.key === current && state.status === "open") {
        // Nothing before this question in the engine: the start screen is
        // where the age, the sex and who answers are changed.
        store(null);
        setInterview(null);
      } else {
        apply(state);
      }
    } catch (caught) {
      setError(reasonOf(caught));
    } finally {
      setBusy(false);
    }
  }

  async function reviewSafety(key: "danger" | "today") {
    if (!interview || busy) return;
    setBusy(true);
    setError(null);
    try {
      apply(await edge.rewindKids(interview.sessionId, key, interview.revision, locale));
    } catch (caught) {
      setError(reasonOf(caught));
    } finally {
      setBusy(false);
    }
  }

  function exit() {
    store(null);
    onExit();
  }

  const step = interview?.step ?? null;
  const blockedQuestion = interview?.status === "blocked" ? interview.result?.blocked : null;
  const safetyQuestion =
    blockedQuestion === "danger" || blockedQuestion === "today" ? blockedQuestion : null;
  return (
    <div className="flex flex-col gap-6" data-population="kids">
      <KidsBanner />
      <FunnelProgress
        phase={
          safetyQuestion
            ? "protection"
            : interview?.result
              ? "result"
              : kidsPhase(step, interview?.stage ?? null, interview !== null)
        }
        answered={interview ? Math.max(0, interview.revision - 2) : 0}
      />
      <header className="flex flex-col gap-1">
        <h1 id="funnel-heading" className="text-2xl font-semibold sm:text-3xl">
          {t("kids.title")}
        </h1>
        <p className="text-somnus-subtle">{t("kids.intro")}</p>
      </header>
      {error ? <KidsError reason={error} /> : null}
      {booting ? <p role="status">{t("kids.actions.continue")}</p> : null}
      {!booting && !interview ? (
        <section
          className="kids-card somnus-fade-in flex flex-col gap-5 rounded-2xl bg-somnus-surface/40 p-5 sm:p-7"
          data-step-key={ageComplete ? "child-sex" : "age-months"}
        >
          {ageComplete ? (
            <>
              <fieldset className="flex min-w-0 flex-col gap-3">
                <legend className="mb-4 text-xl font-semibold">{t("kids.sex.question")}</legend>
                {FUNNEL_SEXES.map((sex) => (
                  <ChoiceCard
                    key={sex}
                    type="radio"
                    name="kids-child-sex"
                    value={sex}
                    checked={childSex === sex}
                    disabled={busy}
                    onChange={() => setChildSex(sex)}
                    label={t(`kids.sex.${sex}`)}
                  />
                ))}
                <div className="flex flex-wrap gap-3 border-t border-[#0f766e]/40 pt-4">
                  <Button
                    variant={childSex === "unknown" ? "primary" : "secondary"}
                    aria-pressed={childSex === "unknown"}
                    disabled={busy}
                    onClick={() => setChildSex("unknown")}
                  >
                    {t("kids.actions.unknown")}
                  </Button>
                  <Button
                    variant={childSex === "declined" ? "primary" : "secondary"}
                    aria-pressed={childSex === "declined"}
                    disabled={busy}
                    onClick={() => setChildSex("declined")}
                  >
                    {t("kids.actions.decline")}
                  </Button>
                </div>
              </fieldset>
              <fieldset className="flex min-w-0 flex-col gap-3">
                <legend className="mb-4 text-xl font-semibold">
                  {t("kids.respondent.question")}
                </legend>
                {KIDS_RESPONDENTS.map((who) => (
                  <ChoiceCard
                    key={who}
                    type="radio"
                    name="kids-respondent"
                    value={who}
                    checked={respondent === who}
                    disabled={busy}
                    onChange={() => setRespondent(who)}
                    label={t(`kids.respondent.${who}`)}
                  />
                ))}
              </fieldset>
              <Button
                onClick={() => void start()}
                disabled={busy || respondent === null || !hasAge || childSex === null}
              >
                {t("kids.actions.continue")}
              </Button>
              <div>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => (needsMonths ? setAgeComplete(false) : onBack())}
                >
                  {t("kids.actions.back")}
                </Button>
              </div>
            </>
          ) : (
            <>
              <h2 className="text-xl font-semibold">{t("kids.monthsTitle")}</h2>
              <p className="text-somnus-subtle">{t("kids.monthsHint", { years })}</p>
              <input
                aria-label={t("kids.monthsTitle")}
                type="number"
                inputMode="numeric"
                min={0}
                max={11}
                required
                value={months}
                onChange={(event) => setMonths(event.target.value)}
                className="w-32 rounded-lg border border-somnus-muted/40 bg-somnus-surface px-3 py-2.5 text-lg"
              />
              <Button disabled={!hasAge} onClick={() => setAgeComplete(true)}>
                {t("kids.actions.continue")}
              </Button>
              <div>
                <Button variant="secondary" onClick={onBack}>
                  {t("kids.actions.back")}
                </Button>
              </div>
            </>
          )}
        </section>
      ) : step ? (
        <>
          {interview?.notices?.length ? (
            <div
              role="status"
              className="kids-card flex flex-col gap-2 rounded-2xl bg-somnus-surface/40 p-5"
            >
              {interview.notices.map((notice) => (
                <p key={notice}>{notice}</p>
              ))}
            </div>
          ) : null}
          <KidsStepView
            key={step.key}
            step={step}
            busy={busy}
            onAnswer={(body) => void send(body)}
          />
          <div>
            <Button variant="secondary" disabled={busy} onClick={() => void back()}>
              {t("kids.actions.back")}
            </Button>
          </div>
        </>
      ) : interview?.result ? (
        <KidsResult
          state={interview}
          busy={busy}
          onReviewSafety={safetyQuestion ? () => void reviewSafety(safetyQuestion) : null}
          onExit={exit}
        />
      ) : null}
    </div>
  );
}

export function KidsStepView({
  step,
  busy,
  onAnswer,
}: {
  step: KidsStep;
  busy: boolean;
  onAnswer: (body: KidsReply) => void;
}) {
  const { t } = useTranslation();
  if (step.kind === "confirm_extraction" && step.extraction) {
    return <ConfirmItems step={step} busy={busy} onAnswer={onAnswer} />;
  }
  return (
    <section
      className="kids-card somnus-fade-in flex flex-col gap-5 rounded-2xl bg-somnus-surface/40 p-5 sm:p-7"
      data-step-key={step.key}
    >
      <p className="text-xs font-semibold uppercase tracking-wide text-[#5eead4]">
        {t("kids.badge")}
      </p>
      <h2 className="whitespace-pre-line text-lg font-semibold leading-relaxed sm:text-xl">
        {step.text}
      </h2>
      {step.ui ? (
        <KidsQuestionControls step={step} ui={step.ui} busy={busy} onAnswer={onAnswer} />
      ) : (
        <StepAnswer step={step} busy={busy} onAnswer={onAnswer} />
      )}
      {step.ui?.absences.length ? (
        <div className="flex flex-wrap gap-3 border-t border-[#0f766e]/40 pt-4">
          {step.ui.absences.map((option) => (
            <Button
              key={option.id}
              variant="secondary"
              disabled={busy}
              onClick={() => onAnswer({ absence: option.id })}
            >
              {option.label}
            </Button>
          ))}
        </div>
      ) : !step.ui && step.allowAbsence ? (
        <div className="flex flex-wrap gap-3 border-t border-[#0f766e]/40 pt-4">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => onAnswer({ absence: "unknown" })}
          >
            {t("kids.actions.unknown")}
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => onAnswer({ absence: "not_observed" })}
          >
            {t("kids.actions.notObserved")}
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => onAnswer({ absence: "declined" })}
          >
            {t("kids.actions.decline")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function ConfirmItems({
  step,
  busy,
  onAnswer,
}: {
  step: KidsStep;
  busy: boolean;
  onAnswer: (body: KidsReply) => void;
}) {
  const { t } = useTranslation();
  const items = step.extraction?.items ?? [];
  const [decisions, setDecisions] = useState<Record<string, KidsDecision>>(() =>
    Object.fromEntries(
      items
        .filter((item) => !item.input)
        .map((item) => [item.id, { id: item.id, decision: "confirmado", value: null }]),
    ),
  );
  const [editing, setEditing] = useState<string | null>(null);
  function decide(
    id: string,
    decision: KidsDecision["decision"],
    value: KidsDecision["value"] = null,
  ) {
    setDecisions((current) => ({ ...current, [id]: { id, decision, value } }));
    setEditing(null);
  }
  return (
    <section className="kids-card flex flex-col gap-4 rounded-2xl bg-somnus-surface/40 p-5 sm:p-7">
      <p className="text-xs font-semibold uppercase tracking-wide text-[#5eead4]">
        {t("kids.badge")}
      </p>
      <h2 className="text-lg font-semibold">{step.text}</h2>
      {items.map((item) => (
        <div
          key={item.id}
          className="flex flex-col gap-2 rounded-lg border border-[#0f766e]/50 p-3"
        >
          <p className="font-medium">{item.question}</p>
          <p>
            {item.answer === "true"
              ? t("kids.actions.yes")
              : item.answer === "false"
                ? t("kids.actions.no")
                : item.answer}
          </p>
          <p className="text-sm text-somnus-subtle">{item.evidence}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant={decisions[item.id]?.decision === "confirmado" ? "primary" : "secondary"}
              disabled={busy}
              onClick={() => decide(item.id, "confirmado")}
            >
              {t("kids.actions.keep")}
            </Button>
            <Button
              variant={decisions[item.id]?.decision === "quitado" ? "primary" : "secondary"}
              disabled={busy}
              onClick={() => decide(item.id, "quitado")}
            >
              {t("kids.actions.drop")}
            </Button>
            {item.input ? (
              <Button
                variant={decisions[item.id]?.decision === "corregido" ? "primary" : "secondary"}
                disabled={busy}
                onClick={() => setEditing(item.id)}
              >
                {t("kids.controls.correct")}
              </Button>
            ) : null}
          </div>
          {item.input && editing === item.id ? (
            <KidsQuestionControls
              step={{
                ...step,
                text: item.question,
                type: item.input.type,
                options: item.input.options,
                minimum: item.input.minimum,
                maximum: item.input.maximum,
              }}
              ui={{
                component:
                  item.input.type === "min"
                    ? "duration"
                    : item.input.type === "int"
                      ? "integer"
                      : item.input.type === "number"
                        ? "number"
                        : "single_select",
                absences: [],
                maxLength: null,
                maxSelected: null,
                otherDetailMaxLength: null,
                fields: [],
                step: item.input.step,
              }}
              busy={busy}
              onAnswer={(body) => decide(item.id, "corregido", body.value ?? null)}
            />
          ) : null}
        </div>
      ))}
      <Button
        disabled={busy || editing !== null || Object.keys(decisions).length !== items.length}
        onClick={() =>
          onAnswer({
            decisions: Object.values(decisions),
          })
        }
      >
        {t("kids.actions.continue")}
      </Button>
    </section>
  );
}

function StepAnswer({
  step,
  busy,
  onAnswer,
}: {
  step: KidsStep;
  busy: boolean;
  onAnswer: (body: { value?: boolean | number | string }) => void;
}) {
  const { t } = useTranslation();
  const [raw, setRaw] = useState("");
  if (step.kind === "info") {
    return (
      <Button disabled={busy} onClick={() => onAnswer({ value: true })}>
        {t("kids.actions.continue")}
      </Button>
    );
  }
  if (step.type === "bool") {
    return (
      <div className="flex flex-wrap gap-3">
        <Button disabled={busy} onClick={() => onAnswer({ value: true })}>
          {t("kids.actions.yes")}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => onAnswer({ value: false })}>
          {t("kids.actions.no")}
        </Button>
      </div>
    );
  }
  if (step.type === "enum" || step.kind === "revise") {
    return (
      <div className="flex flex-col gap-3">
        {step.options.map((option) => (
          <Button
            key={option.id}
            variant="secondary"
            disabled={busy}
            onClick={() => onAnswer({ value: option.id })}
          >
            {option.label}
          </Button>
        ))}
      </div>
    );
  }
  const numeric = step.type === "int" || step.type === "min" || step.type === "number";
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (numeric) onAnswer({ value: Number(raw) });
        else onAnswer({ value: raw.trim() });
      }}
    >
      {step.type === "text" ? (
        <textarea
          value={raw}
          onChange={(event) => setRaw(event.target.value)}
          rows={4}
          className="rounded-lg border border-somnus-muted/40 bg-somnus-surface px-3 py-2.5"
        />
      ) : (
        <input
          type={numeric ? "number" : "text"}
          inputMode={numeric ? "numeric" : "text"}
          min={step.minimum ?? undefined}
          max={step.maximum ?? undefined}
          value={raw}
          onChange={(event) => setRaw(event.target.value)}
          className="w-40 rounded-lg border border-somnus-muted/40 bg-somnus-surface px-3 py-2.5 text-lg"
        />
      )}
      <div>
        <Button type="submit" disabled={busy || raw.trim() === ""}>
          {t("kids.actions.continue")}
        </Button>
      </div>
    </form>
  );
}

function KidsResult({
  state,
  busy,
  onReviewSafety,
  onExit,
}: {
  state: KidsState;
  busy: boolean;
  onReviewSafety: (() => void) | null;
  onExit: () => void;
}) {
  const { t } = useTranslation();
  const [diary, setDiary] = useState(false);
  const result = state.result;
  if (!result) return null;
  if (diary) return <KidsDiary sessionId={state.sessionId} onBack={() => setDiary(false)} />;
  return (
    <section className="kids-card flex flex-col gap-4 rounded-2xl bg-somnus-surface/40 p-5 sm:p-7">
      <p className="text-xs font-semibold uppercase tracking-wide text-[#5eead4]">
        {t("kids.badge")}
      </p>
      <h2 className="text-xl font-semibold">
        {t(onReviewSafety ? "kids.safetyUnclear" : "kids.resultTitle")}
      </h2>
      {result.messages.map((line) => (
        <p key={line}>{line}</p>
      ))}
      {result.narrative ? <p>{result.narrative}</p> : null}
      {result.handoff === "adult" ? <p>{t("kids.errors.adult_handoff")}</p> : null}
      <p className="text-sm text-somnus-subtle">{result.limits}</p>
      {result.clinicalStatus === "pending_pediatric_review" ? (
        <p className="text-sm text-somnus-subtle">{t("kids.pendingReview")}</p>
      ) : null}
      {result.assessment && result.diaryStatus === "accepted" ? (
        <div>
          <Button onClick={() => setDiary(true)}>{t("kids.diary.title")}</Button>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-3">
        {onReviewSafety ? (
          <Button disabled={busy} onClick={onReviewSafety}>
            {t("kids.reviewSafety")}
          </Button>
        ) : null}
        <Button variant="secondary" disabled={busy} onClick={onExit}>
          {t("kids.actions.restart")}
        </Button>
      </div>
    </section>
  );
}

function KidsError({ reason }: { reason: string }) {
  const { t } = useTranslation();
  const known = [
    "identifying_data",
    "invalid_value",
    "revision_conflict",
    "guardian_required",
    "adult_handoff",
    "kids_disabled",
  ];
  return (
    <p role="alert" className="text-somnus-danger">
      {t(`kids.errors.${known.includes(reason) ? reason : "generic"}`)}
    </p>
  );
}

function reasonOf(caught: unknown): string {
  return caught instanceof ApiRequestError && caught.reason ? caught.reason : "generic";
}
