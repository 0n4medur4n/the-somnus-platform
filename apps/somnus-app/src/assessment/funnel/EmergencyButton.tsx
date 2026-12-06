import type { FunnelEmergency } from "@somnus/api-contracts";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

/** The engine's safety questions: their own look, and the emergency button at its largest. */
export function isSafetyQuestion(questionId: string | undefined): boolean {
  return questionId !== undefined && /^S[1-4]$/.test(questionId);
}

type Contact = FunnelEmergency["contacts"][number];

function telOf(number: string): string {
  return `tel:${number.replace(/\s/g, "")}`;
}

function countryName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * The red emergency button (ADR 0033), on every screen of the interview and on
 * its result. It opens the phone numbers of the place the interview is held
 * from, as morpheo sends them: read from the connection's IP when the interview
 * started, never asked, never stored as an address. A place that could not be
 * told gets 112 and says so. A morpheo that predates places sends nothing: then
 * 112 alone, which answers across the European Union.
 *
 * `prominent`: the safety questions and an urgent result show it full width.
 */
export function EmergencyButton({
  emergency,
  prominent = false,
}: {
  emergency: FunnelEmergency | null | undefined;
  prominent?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const headingId = useId();
  const contacts: readonly Contact[] = emergency?.contacts.length
    ? emergency.contacts
    : [{ number: "112", kind: "emergency", label: t("funnel.emergency.fallbackLabel") }];
  const country = emergency?.known && emergency.country ? emergency.country : null;
  const locale = i18n.resolvedLanguage ?? "es";

  return (
    <div className={prominent ? "flex flex-col gap-3" : "flex flex-col items-end gap-3"}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
        data-testid="emergency-button"
        className={
          prominent
            ? "flex w-full items-center justify-center gap-2 rounded-xl bg-somnus-alert px-5 py-4 text-lg font-semibold text-white shadow-lg shadow-black/20 hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-somnus-alert"
            : "inline-flex items-center gap-2 rounded-full bg-somnus-alert px-4 py-2 font-semibold text-white hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-somnus-alert"
        }
      >
        <AlertIcon />
        {prominent ? t("funnel.emergency.buttonLong") : t("funnel.emergency.button")}
      </button>
      {open ? (
        <section
          id={panelId}
          aria-labelledby={headingId}
          data-testid="emergency-panel"
          className="somnus-fade-in flex w-full flex-col gap-4 rounded-2xl border-2 border-somnus-alert bg-somnus-surface p-5 text-left shadow-lg shadow-black/20"
        >
          <div className="flex items-start justify-between gap-3">
            <h2 id={headingId} className="text-lg font-semibold">
              {t("funnel.emergency.title")}
            </h2>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-md px-2 py-1 text-sm text-somnus-subtle underline hover:text-somnus-text"
            >
              {t("funnel.emergency.close")}
            </button>
          </div>
          <p className="font-medium">{t("funnel.emergency.danger")}</p>
          <ul className="flex flex-col gap-2">
            {contacts.map((contact) => (
              <li key={`${contact.kind}-${contact.number}`}>
                <a
                  href={telOf(contact.number)}
                  aria-label={t("funnel.emergency.call", {
                    number: contact.number,
                    label: contact.label,
                  })}
                  data-kind={contact.kind}
                  className={
                    contact.kind === "emergency"
                      ? "flex items-center justify-between gap-3 rounded-xl bg-somnus-alert px-4 py-3 text-white hover:brightness-110"
                      : "flex items-center justify-between gap-3 rounded-xl border border-somnus-muted/40 px-4 py-3 hover:bg-somnus-background/40"
                  }
                >
                  <span className="font-medium">{contact.label}</span>
                  <span className="font-mono text-xl font-bold tracking-wide">
                    {contact.number}
                  </span>
                </a>
              </li>
            ))}
          </ul>
          <p className="text-sm text-somnus-subtle" data-testid="emergency-place">
            {country
              ? t("funnel.emergency.place", { country: countryName(country, locale) })
              : t("funnel.emergency.unknown")}
          </p>
          {emergency ? (
            <p className="text-xs text-somnus-subtle">
              {t("funnel.emergency.privacy")}{" "}
              <a
                href="https://db-ip.com"
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                {t("funnel.emergency.attribution")}
              </a>
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function AlertIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-5 w-5 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.9.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" />
    </svg>
  );
}

/** A warning triangle, for the safety questions. */
export function WarningIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-5 w-5 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </svg>
  );
}
