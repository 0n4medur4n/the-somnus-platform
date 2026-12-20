import type { Locator, Page } from "@playwright/test";
import ca from "../../src/i18n/locales/ca.json" with { type: "json" };
import es from "../../src/i18n/locales/es.json" with { type: "json" };
import { fillAboutYou } from "./support/about.js";
import { expect, test } from "./support/console.js";
import { escapeRe, getSignInLink, uniqueEmail } from "./support/emulator.js";

test.skip(process.env["KIDS_V06_ENABLED"] !== "true", "requires the local Kids v0.6 service");
test.use({ timezoneId: "UTC" });

async function start(page: Page, locale: "es" | "ca" = "es") {
  await page.goto(`/assessment?lng=${locale}`);
  return startFromConsent(page, locale === "es" ? es : ca);
}

async function enterAge(page: Page, messages: typeof es | typeof ca, years: string) {
  await page.getByLabel(messages.assessment.consent.label, { exact: true }).check();
  await page.getByRole("button", { name: messages.funnel.actions.start, exact: true }).click();
  const age = page.locator('section[data-step-key="AGE"]');
  await age.locator('input[type="number"]').fill(years);
  await age.getByRole("button", { name: messages.funnel.actions.continue, exact: true }).click();
  return page.locator('[data-population="kids"]');
}

async function startFromConsent(page: Page, messages: typeof es | typeof ca) {
  const kids = await enterAge(page, messages, "7");
  await expect(kids.getByLabel(messages.kids.monthsTitle, { exact: true })).toHaveCount(0);
  const sex = kids.locator('section[data-step-key="child-sex"]');
  await expect(sex.getByRole("radio", { checked: true })).toHaveCount(0);
  await sex.getByRole("radio", { name: messages.kids.sex.hombre, exact: true }).check();
  // Who answers is chosen here, once: the engine does not ask it again.
  await sex.getByRole("radio", { name: messages.kids.respondent.mother, exact: true }).check();
  await sex.getByRole("button", { name: messages.kids.actions.continue, exact: true }).click();
  await expect(kids.locator('section[data-step-key="story"]')).toBeVisible();
  await expect(kids.locator('section[data-step-key="respondent"]')).toHaveCount(0);
  return kids;
}

async function runToResult(
  page: Page,
  kids: Locator,
  caseType: "conciliación" | "respiración",
  stopAt?: "danger",
) {
  const seen: string[] = [];
  for (let count = 0; count < 48; count += 1) {
    if (await kids.getByRole("heading", { name: es.kids.resultTitle }).isVisible()) break;
    const step = kids.locator("section[data-step-key]");
    await expect(step).toBeVisible();
    const key = await step.getAttribute("data-step-key");
    if (!key) throw new Error("Missing Kids step");
    if (key === stopAt) return seen;
    expect(seen).not.toContain(key);
    seen.push(key);
    expect(key).not.toMatch(/^(preterm|concern|difficulty|development)$/);

    const click = (name: string) => step.getByRole("button", { name, exact: true }).click();
    const next = () => click(es.kids.actions.continue);
    const response = page.waitForResponse(
      (response) =>
        response.url().includes("/v1/kids/sessions/") && response.url().includes("/answers"),
    );
    expect(key).not.toBe("respondent");
    if (key === "story") await click("No tengo una preocupación concreta");
    else if (key === "danger") {
      await expect(step.getByRole("button")).toHaveText([
        "Sí",
        "No",
        "No lo sé",
        "Prefiero no responder",
      ]);
      await expect(step.locator('[aria-pressed="true"], input:checked')).toHaveCount(0);
      await expect(kids.locator('[aria-current="step"]')).toHaveText(
        es.funnel.progress.parts.protection,
      );
      await click(es.kids.actions.no);
    } else if (key === "diary") {
      await expect(step.getByRole("button")).toHaveText([
        "Sí, quiero registrar el sueño",
        "No, por ahora",
        "Prefiero no responder",
      ]);
      if (caseType === "respiración") {
        await expect(kids.getByRole("status")).toContainText("No esperes al diario.");
      }
      await page.screenshot({
        path: test.info().outputPath("oferta-diario.png"),
        fullPage: true,
      });
      await click(caseType === "respiración" ? "Sí, quiero registrar el sueño" : "No, por ahora");
    } else if (key === "summary") await next();
    else if (key === "confirm") await click("Sí, es correcto");
    else if (key === "goal") await click("Prefiero no responder");
    else if (["night", "nap", "latency"].includes(key)) {
      await expect(step.getByLabel("Horas")).toHaveValue("");
      await expect(step.getByLabel("Minutos")).toHaveValue("");
      await step.getByLabel("Horas").fill(key === "night" ? "10" : "0");
      await step.getByLabel("Minutos").fill(key === "latency" ? "30" : "0");
      await next();
    } else if (key === "frequency" || key === "days") {
      await step.getByRole("spinbutton").fill("5");
      await next();
    } else {
      const positive =
        caseType === "conciliación"
          ? ["bed", "impact", "opportunity", "months"]
          : ["snore", "pauses", "recurrent"];
      await click(positive.includes(key) ? "Sí" : "No");
    }
    const answered = await response;
    expect(answered.ok()).toBe(true);
    await expect(kids.locator(`section[data-step-key="${key}"]`)).toHaveCount(0);
  }
  return seen;
}

for (const caseType of ["conciliación", "respiración"] as const) {
  test(`@v2 Kids v0.6: siete años, ${caseType}`, async ({ page }) => {
    const kids = await start(page);
    await expect(kids.locator('section[data-step-key="story"]')).toBeVisible();
    await expect(kids.locator('section[data-step-key="danger"]')).toHaveCount(0);

    const seen = await runToResult(page, kids, caseType);

    await expect(kids.getByRole("heading", { name: es.kids.resultTitle })).toBeVisible();
    await expect(kids.getByText(es.kids.pendingReview)).toHaveCount(0);
    expect(seen.slice(-5)).toEqual(["danger", "today", "diary", "summary", "confirm"]);
    if (caseType === "respiración") {
      expect(seen).toContain("recurrent");
      expect(
        seen.filter((key) =>
          ["opportunity", "frequency", "days", "months", "latency"].includes(key),
        ),
      ).toEqual([]);
      await kids.getByRole("button", { name: es.kids.diary.title }).click();
      await kids.getByLabel(es.kids.diary.date, { exact: true }).fill("2026-12-17");
      await kids.getByRole("combobox", { name: es.kids.diary.observer }).selectOption("mother");
      await kids.getByRole("combobox", { name: es.kids.diary.dayType }).selectOption("school");
      await kids.getByLabel(es.kids.diary.onset, { exact: true }).fill("2026-12-16T21:40");
      await kids.getByLabel(es.kids.diary.finalWake, { exact: true }).fill("2026-12-17T07:15");
      for (const label of [es.kids.diary.wake, es.kids.diary.naps]) {
        await kids
          .getByRole("group", { name: label })
          .getByRole("button", { name: es.kids.diary.none })
          .click();
      }
      await kids.getByRole("button", { name: es.kids.diary.save }).click();
      await expect(kids.getByRole("status")).toContainText("1 de 15 días con datos completos.");
      await page.screenshot({
        path: test.info().outputPath("diario-registrado.png"),
        fullPage: true,
      });
    } else {
      expect(seen).toEqual(
        expect.arrayContaining(["bed", "frequency", "days", "months", "latency"]),
      );
    }
  });
}

test("@v2 Kids v0.6: només els estats admesos en català", async ({ page }) => {
  const kids = await start(page);
  await runToResult(page, kids, "conciliación", "danger");
  await page.goto("/assessment?lng=ca");
  const danger = kids.locator('section[data-step-key="danger"]');
  await expect(danger.getByRole("button")).toHaveText([
    "Sí",
    "No",
    "No ho sé",
    "Prefereixo no respondre",
  ]);
});

test("@v2 Kids v0.6: con sesión iniciada, la seguridad va al final y se puede aclarar", async ({
  page,
}) => {
  const email = uniqueEmail("kids-guardian");
  await page.goto("/login?lng=es");
  await page.getByLabel(es.login.emailLabel, { exact: true }).fill(email);
  await page.getByRole("button", { name: es.login.sendLink }).click();
  await expect(page.getByRole("status")).toContainText(email);
  await page.goto(await getSignInLink(email));
  await page.getByLabel(es.register.firstName, { exact: true }).fill("Ada");
  await page.getByLabel(es.register.lastName, { exact: true }).fill("Lovelace");
  await page.getByRole("button", { name: es.register.next }).click();
  await fillAboutYou(page, es);
  await page.getByRole("radio", { name: new RegExp(escapeRe(es.register.roleAdult)) }).check();
  await page.getByRole("button", { name: es.register.next }).click();
  await page.getByLabel(es.register.ageLabel, { exact: true }).fill("34");
  await page.getByLabel(es.register.consentTerms, { exact: true }).check();
  await page.getByLabel(es.register.consentPrivacy, { exact: true }).check();
  await page.getByRole("button", { name: es.register.submit }).click();
  await page.waitForURL("**/assessment");
  await page.goto("/assessment?lng=es");
  await expect(page.getByRole("button", { name: es.common.signOut })).toBeVisible();

  const kids = await startFromConsent(page, es);
  const activeStage = kids.locator('[aria-current="step"]');
  const danger = kids.locator('section[data-step-key="danger"]');
  const today = kids.locator('section[data-step-key="today"]');
  const result = kids.getByRole("heading", { name: es.kids.resultTitle, exact: true });
  const safetyPause = kids.getByRole("heading", { name: es.kids.safetyUnclear });
  const review = kids.getByRole("button", { name: es.kids.reviewSafety });
  const explored = await runToResult(page, kids, "conciliación", "danger");
  expect(explored).toEqual(expect.arrayContaining(["bed", "days"]));
  await expect(danger).toBeVisible();
  await expect(activeStage).toHaveText(es.funnel.progress.parts.protection);
  await danger.getByRole("button", { name: es.kids.actions.unknown, exact: true }).click();
  await expect(safetyPause).toBeVisible();
  await expect(result).toHaveCount(0);
  await expect(activeStage).toHaveText(es.funnel.progress.parts.protection);

  await page.reload();
  await expect(safetyPause).toBeVisible();
  await review.click();
  await expect(danger).toBeVisible();
  await danger.getByRole("button", { name: es.kids.actions.no, exact: true }).click();
  await expect(today).toBeVisible();
  await today.getByRole("button", { name: es.kids.actions.no, exact: true }).click();
  await expect(kids.locator('section[data-step-key="diary"]')).toBeVisible();
  await expect(result).toHaveCount(0);
  const seen = await runToResult(page, kids, "conciliación");
  expect(seen).toEqual(["diary", "summary", "confirm"]);
  await expect(result).toBeVisible();
  await page.getByRole("button", { name: es.common.signOut }).click();
  await expect(page).toHaveURL(/\/login(?:[?#]|$)/);
  await expect(page.getByRole("heading", { name: es.login.title })).toBeVisible();
});

test("@v2 Kids v0.6: a los dos años pregunta el sexo después de completar la edad", async ({
  page,
}) => {
  await page.goto("/assessment?lng=es");
  const kids = await enterAge(page, es, "2");
  const months = kids.locator('section[data-step-key="age-months"]');
  const sex = kids.locator('section[data-step-key="child-sex"]');
  await expect(months).toBeVisible();
  await expect(sex).toHaveCount(0);
  await expect(months.getByRole("button", { name: es.kids.actions.continue })).toBeDisabled();
  await months.getByLabel(es.kids.monthsTitle, { exact: true }).fill("6");
  await months.getByRole("button", { name: es.kids.actions.continue }).click();
  await expect(sex.getByText(es.kids.sex.question, { exact: true })).toBeVisible();
  const sexGroup = sex.getByRole("group", { name: es.kids.sex.question });
  await expect(sexGroup.getByRole("radio")).toHaveCount(2);
  await expect(sex.getByRole("radio", { checked: true })).toHaveCount(0);
  await sex.getByRole("radio", { name: es.kids.respondent.guardian, exact: true }).check();
  await expect(sex.getByRole("button", { name: es.kids.actions.continue })).toBeDisabled();
  await sex.getByRole("button", { name: es.kids.actions.unknown, exact: true }).click();
  const created = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && response.url().endsWith("/v1/kids/sessions"),
  );
  await sex.getByRole("button", { name: es.kids.actions.continue }).click();
  const response = await created;
  expect(response.ok()).toBe(true);
  expect(response.request().postDataJSON()).toMatchObject({
    ageMonths: 30,
    childSex: "unknown",
    respondent: "guardian",
  });
  await expect(kids.locator('section[data-step-key="story"]')).toBeVisible();
});

test("@v2 Kids v0.6: el peligro del relato interrumpe antes de preguntar por el sueño", async ({
  page,
}) => {
  const kids = await start(page);
  const story = kids.locator('section[data-step-key="story"]');
  await story.locator("textarea").fill("Tiene los labios azules.");
  await story.getByRole("button", { name: es.kids.actions.continue, exact: true }).click();
  const check = kids.locator('section[data-step-key="recheck:danger"]');
  await check.getByRole("button", { name: es.kids.actions.yes, exact: true }).click();
  await expect(kids.getByRole("heading", { name: es.kids.resultTitle })).toBeVisible();
  await expect(kids.locator("section[data-step-key]")).toHaveCount(0);
});
