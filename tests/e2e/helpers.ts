import { expect, type Page } from "@playwright/test";
import { addDays, todayInClub } from "../../src/domain/time";

export const tomorrow = () => addDays(todayInClub(), 1);

export async function login(page: Page, username: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Usuario").fill(username);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/$/);
}

export async function openFreeCell(page: Page, courtIdx: number, minutes: number) {
  const cell = page.getByTestId(`free-${courtIdx}-${minutes}`);
  await cell.scrollIntoViewIfNeeded();
  await cell.click();
  await expect(page.getByRole("heading", { name: "Nuevo turno" })).toBeVisible();
}

export async function createQuickClient(page: Page, name: string) {
  await page.getByRole("button", { name: "Crear cliente nuevo" }).click();
  await page.getByLabel("Nuevo cliente").fill(name);
  await page.getByRole("button", { name: "Guardar cliente" }).click();
  await expect(page.getByText(name).first()).toBeVisible();
}
