import type { Page } from "@playwright/test";
import ca from "../../src/i18n/locales/ca.json" with { type: "json" };
import es from "../../src/i18n/locales/es.json" with { type: "json" };
import { expect, test } from "./support/console.js";

test.skip(process.env["KIDS_V06_ENABLED"] !== "true", "requires the local Kids v0.6 service");
test.use({ timezoneId: "UTC" });

async function start(page: Page, locale: "es" | "ca" = "es") {
  const messages = locale === "es" ? es : ca;
  await page.goto(`/assessment?lng=${locale}`);
  await page.getByLabel(messages.assessment.consent.label, { exact: true }).check();
  await page.getByRole("button", { name: messages.funnel.actions.start, exact: true }).click();
  const age = page.locator('section[data-step-key="AGE"]');
  await age.locator('input[type="number"]').fill("7");
  await age.getByRole("button", { name: messages.funnel.actions.continue, exact: true }).click();
  const kids = page.locator('[data-population="kids"]');
  await kids.getByLabel(messages.kids.guardian, { exact: true }).check();
  await kids.getByLabel(messages.kids.monthsTitle, { exact: true }).fill("0");
  await kids.getByRole("button", { name: messages.kids.actions.continue, exact: true }).click();
  return kids;
}

for (const caseType of ["conciliación", "respiración"]) {
  test(`@v2 Kids v0.6: siete años, ${caseType}`, async ({ page }) => {
    const kids = await start(page);
    const danger = kids.locator('section[data-step-key="danger"]');
    await expect(danger).toBeVisible();
    await expect(danger.getByRole("button")).toHaveText([
      "Sí",
      "No",
      "No lo sé",
      "Prefiero no responder",
    ]);
    await expect(danger.locator('[aria-pressed="true"], input:checked')).toHaveCount(0);
    await page.screenshot({
      path: test.info().outputPath("estados-permitidos.png"),
      fullPage: true,
    });

    const seen: string[] = [];
    for (let count = 0; count < 48; count += 1) {
      if (await kids.getByRole("heading", { name: es.kids.resultTitle }).isVisible()) break;
      const step = kids.locator("section[data-step-key]");
      await expect(step).toBeVisible();
      const key = await step.getAttribute("data-step-key");
      if (!key) throw new Error("Missing Kids step");
      expect(seen).not.toContain(key);
      seen.push(key);
      expect(key).not.toMatch(/^(preterm|concern|difficulty|development)$/);

      const click = (name: string) => step.getByRole("button", { name, exact: true }).click();
      const next = () => click(es.kids.actions.continue);
      const response = page.waitForResponse(
        (response) =>
          response.url().includes("/v1/kids/sessions/") && response.url().includes("/answers"),
      );
      if (key === "respondent") await click("Madre");
      else if (key === "story") await click("No tengo una preocupación concreta");
      else if (key === "diary") {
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

    await expect(kids.getByRole("heading", { name: es.kids.resultTitle })).toBeVisible();
    await expect(kids.getByText(es.kids.pendingReview)).toHaveCount(0);
    expect(seen).toContain("diary");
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
  const kids = await start(page, "ca");
  const danger = kids.locator('section[data-step-key="danger"]');
  await expect(danger.getByRole("button")).toHaveText([
    "Sí",
    "No",
    "No ho sé",
    "Prefereixo no respondre",
  ]);
});
