import { expect, test } from "@playwright/test";
import { addDays } from "../../src/domain/time";
import { createQuickClient, login, openFreeCell, tomorrow } from "./helpers";

test.describe.configure({ mode: "serial" });

let firstPrice = 0; // lo que se cobró en el primer flujo (para chequear la caja)

test("login incorrecto muestra error y no entra", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Usuario").fill("admin");
  await page.getByLabel("Contraseña").fill("mala-clave");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page.getByText("Usuario o contraseña incorrectos.")).toBeVisible();
  await page.goto("/caja");
  await expect(page).toHaveURL(/\/login$/);
});

test("login: tras 5 intentos fallidos se bloquea temporalmente (por usuario+IP)", async ({
  page,
}) => {
  await page.goto("/login");
  const submit = () =>
    Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST"),
      page.getByRole("button", { name: "Ingresar" }).click(),
    ]);
  for (let i = 0; i < 5; i++) {
    await page.getByLabel("Usuario").fill("intruso");
    await page.getByLabel("Contraseña").fill(`mala-${i}`);
    await submit();
  }
  // incluso con la clave correcta sigue bloqueado
  await page.getByLabel("Usuario").fill("intruso");
  await page.getByLabel("Contraseña").fill("admin123");
  await submit();
  await expect(page.getByText("Demasiados intentos, probá en unos minutos.")).toBeVisible();
  // otro usuario no se ve afectado
  await login(page, "admin", "admin123");
});

test("login -> crear turno del día -> cobrar -> verlo en caja", async ({ page }) => {
  await login(page, "admin", "admin123");
  await page.goto(`/?fecha=${tomorrow()}`);
  await openFreeCell(page, 0, 600); // Cancha 1, 10:00
  await createQuickClient(page, "Cliente E2E Uno");
  const price = await page.getByLabel("Precio", { exact: true }).inputValue();
  expect(Number(price)).toBeGreaterThan(0);
  firstPrice = Number(price);
  await page.getByRole("button", { name: "Crear turno" }).click();
  await expect(page.getByText("Turno creado.")).toBeVisible();

  const booking = page.getByTestId(/^booking-/).filter({ hasText: "Cliente E2E Uno" });
  await expect(booking).toBeVisible();
  await expect(booking).toContainText("Pendiente");
  await booking.click();

  await page.getByRole("button", { name: "Cobrar" }).click();
  await expect(page.getByText("Pago registrado.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(booking).toContainText("Pagado");

  await page.goto("/caja");
  const formatted = Number(price).toLocaleString("es-AR");
  await expect(page.getByTestId("caja-canchas")).toContainText(formatted);
  await expect(page.getByTestId("caja-total")).toContainText(formatted);
  await expect(page.getByTestId("caja-buffet")).toContainText("$ 0");
});

test("no se puede crear un turno solapado desde la UI", async ({ page }) => {
  await login(page, "admin", "admin123");
  await page.goto(`/?fecha=${tomorrow()}`);
  // 10:00 de Cancha 1 ya está ocupado: la celda libre de 10:30 no existe
  await expect(page.getByTestId("free-0-600")).toHaveCount(0);
  await expect(page.getByTestId("free-0-630")).toHaveCount(0);
  await openFreeCell(page, 0, 540); // 09:00: libre; pedir 2 h pisa el turno de las 10:00
  await createQuickClient(page, "Cliente E2E Solapado");
  await page.getByLabel("Duración").selectOption("120");
  await page.getByRole("button", { name: "Crear turno" }).click();
  await expect(page.getByText(/ya está ocupada/)).toBeVisible();
});

test("crear fijo -> liberar fecha -> reservar ese hueco", async ({ page }) => {
  await login(page, "admin", "admin123");
  await page.goto(`/?fecha=${tomorrow()}`);
  await openFreeCell(page, 1, 720); // Cancha 2, 12:00
  await createQuickClient(page, "Cliente E2E Fijo");
  await page.getByLabel("Repetir semanalmente").check();
  await page.getByRole("button", { name: "Crear serie" }).click();
  await expect(page.getByText(/Serie creada: \d+ turnos/)).toBeVisible();

  const fijo = page.getByTestId(/^booking-/).filter({ hasText: "Cliente E2E Fijo" });
  await expect(fijo).toBeVisible();
  await expect(page.getByTestId("free-1-720")).toHaveCount(0);

  await page.goto("/fijos");
  await expect(page.getByText("Cliente E2E Fijo")).toBeVisible();

  await page.goto(`/?fecha=${tomorrow()}`);
  await fijo.click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Liberar fecha" }).click();
  await expect(page.getByText("Fecha liberada.")).toBeVisible();

  // la cancha quedó libre: se puede reservar un turno del día en ese hueco
  await expect(page.getByTestId("free-1-720")).toBeVisible();
  await openFreeCell(page, 1, 720);
  await createQuickClient(page, "Cliente E2E Hueco");
  await page.getByRole("button", { name: "Crear turno" }).click();
  await expect(page.getByText("Turno creado.")).toBeVisible();
  await expect(
    page.getByTestId(/^booking-/).filter({ hasText: "Cliente E2E Hueco" }),
  ).toBeVisible();
});

test("RECEPCION no ve caja, reportes ni config; el servidor también lo rechaza", async ({
  page,
}) => {
  await login(page, "recepcion", "recepcion123");
  const nav = page.getByRole("navigation", { name: "Principal" });
  await expect(nav.getByRole("link", { name: "Hoy" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Buffet" })).toBeVisible();
  for (const name of ["Caja", "Reportes", "Config"]) {
    await expect(nav.getByRole("link", { name })).toHaveCount(0);
  }
  for (const url of ["/caja", "/reportes", "/config"]) {
    await page.goto(url);
    await expect(page).toHaveURL(/\/$/);
  }
  const csv = await page.request.get(
    "/reportes/export?tipo=recaudacion&desde=2026-01-01&hasta=2026-01-31",
  );
  expect(csv.status()).toBe(403);
  // RECEPCION también puede cambiar el precio del turno al crearlo
  await page.goto(`/?fecha=${tomorrow()}`);
  await openFreeCell(page, 2, 600);
  await expect(page.getByLabel("Precio", { exact: true })).toBeVisible();
});

test("buffet: venta de recepción aparece en la caja del administrador, separada de canchas", async ({
  page,
}) => {
  await login(page, "recepcion", "recepcion123");
  await page.goto("/buffet");
  await page.getByLabel("Artículo").fill("Agua e2e");
  await page.getByLabel("Cantidad").fill("2");
  await page.getByLabel("Precio unitario").fill("1500");
  await page.getByRole("button", { name: "Registrar venta" }).click();
  await expect(page.getByText("Venta registrada.")).toBeVisible();
  await expect(page.getByText("2 × Agua e2e")).toBeVisible();
  await page.getByRole("button", { name: "Salir" }).click();

  await login(page, "admin", "admin123");
  await page.goto("/caja");
  await expect(page.getByTestId("caja-buffet")).toContainText("3.000");
});

test("cancelado se ve en gris y no bloquea el horario", async ({ page }) => {
  await login(page, "admin", "admin123");
  await page.goto(`/?fecha=${tomorrow()}`);
  await openFreeCell(page, 3, 840); // Cancha 4, 14:00
  await createQuickClient(page, "Cliente E2E No Vino");
  await page.getByRole("button", { name: "Crear turno" }).click();
  await expect(page.getByText("Turno creado.")).toBeVisible();
  const block = page.getByTestId(/^booking-/).filter({ hasText: "Cliente E2E No Vino" });
  await block.click();
  // turno de un solo día y sin pagos: «Cancelar» lo cancela de una
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(page.getByText("Turno cancelado.")).toBeVisible();
  // por defecto la grilla oculta los cancelados: el horario queda libre sin rastro
  await expect(page.getByTestId(/^ghost-/).filter({ hasText: "Cliente E2E No Vino" })).toHaveCount(
    0,
  );
  await page.getByLabel(/Mostrar cancelados/).check();
  await expect(
    page.getByTestId(/^ghost-/).filter({ hasText: "Cliente E2E No Vino" }),
  ).toBeVisible();
  // el horario sigue libre: se puede volver a reservar
  await expect(page.getByTestId("free-3-840")).toBeVisible();
  await openFreeCell(page, 3, 840);
  await page.keyboard.press("Escape");
});

test("entrenamiento mensual: serie grupal -> alumno -> cobrar mes -> caja (Canchas)", async ({
  page,
}) => {
  await login(page, "admin", "admin123");
  // profesor
  await page.goto("/profesores");
  await page.getByLabel("Nuevo profesor").fill("Profe E2E");
  await page.getByRole("button", { name: "Agregar" }).click();
  await expect(page.getByText("Profesor agregado.")).toBeVisible();

  await page.goto(`/?fecha=${tomorrow()}`);
  await openFreeCell(page, 2, 1080); // Cancha 3, 18:00
  await page.getByLabel("Tipo").selectOption("CLASE_GRUPAL");
  await page.getByLabel("Profesor").selectOption({ label: "Profe E2E" });
  await page.getByLabel("Repetir semanalmente").check();
  await page.getByLabel(/Se cobra una cuota mensual/).check();
  await page.getByRole("textbox", { name: "Cuota mensual por alumno" }).fill("30000");
  await page.getByRole("button", { name: "Crear serie" }).click();
  await expect(page.getByText(/Serie creada: \d+ turnos/)).toBeVisible();

  const cls = page.getByTestId(/^booking-/).filter({ hasText: "Profe E2E" });
  await expect(cls).toBeVisible();
  await cls.click();
  await expect(page.getByText(/Cuota mensual por alumno/)).toBeVisible();
  await page.getByRole("button", { name: "Crear cliente nuevo" }).click();
  await page.getByLabel("Nuevo cliente").fill("Alumno E2E Mensual");
  await page.getByRole("button", { name: "Guardar cliente" }).click();
  await page.getByLabel(/Aplicar también a las próximas clases/).check();
  await page.getByRole("button", { name: /Inscribir a Alumno E2E Mensual/ }).click();
  await expect(page.getByText(/\d+ inscriptos?/)).toBeVisible();

  await page.getByRole("button", { name: "Cobrar" }).click();
  await expect(page.getByText("Pago registrado.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(cls).toContainText("30.000");

  await page.goto("/caja");
  const row = page.getByRole("row").filter({ hasText: "Entrenamiento" });
  await expect(row).toContainText("Alumno E2E Mensual");
  await expect(row).toContainText("30.000");
  await expect(row).toContainText("Canchas");
  const expected = (firstPrice + 30000).toLocaleString("es-AR");
  await expect(page.getByTestId("caja-dia-canchas")).toContainText(expected);
  // total del día = canchas + buffet (las 2 unidades de agua del test anterior: $ 3.000)
  await expect(page.getByTestId("caja-dia-buffet")).toContainText("3.000");
  await expect(page.getByTestId("caja-dia-total")).toContainText(
    (firstPrice + 30000 + 3000).toLocaleString("es-AR"),
  );
});

test("cambiar la cuota mensual desde el mes siguiente no altera el mes ya cobrado", async ({
  page,
}) => {
  await login(page, "admin", "admin123");
  const paidMonth = tomorrow().slice(0, 7); // el mes que se cobró en el test anterior
  const [y, m] = paidMonth.split("-").map(Number);
  const nextMonth = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;

  await page.goto("/fijos");
  await page
    .getByRole("row")
    .filter({ hasText: "Profe E2E" })
    .getByRole("link", { name: "Ver" })
    .click();
  await page.locator("#se-monthly").fill("35000");
  await page.locator("#se-monthly-from").fill(nextMonth);
  await page.getByRole("button", { name: "Aplicar cambios" }).click();
  await expect(page.getByText(/Serie actualizada/)).toBeVisible();

  await page.reload();
  const fees = page.getByTestId(/^fees-/).filter({ hasText: "Alumno E2E Mensual" });
  const monthSelect = fees.getByLabel("Mes a cobrar");
  // el mes cobrado conserva su cuota (30.000 de 30.000) y el siguiente ya usa la nueva (35.000)
  await expect(monthSelect.locator(`option[value="${paidMonth}"]`)).toHaveText(
    /30\.000 \/ \$?\s?30\.000/,
  );
  await expect(monthSelect.locator(`option[value="${nextMonth}"]`)).toHaveText(/\/ \$?\s?35\.000/);
  await expect(fees.getByText(`${paidMonth} · Pagado`)).toBeVisible();
});

test("editar un fijo desde una fecha: las fechas futuras cambian de hora y la pagada queda intacta", async ({
  page,
}) => {
  await login(page, "admin", "admin123");
  const day1 = tomorrow();
  const day2 = addDays(day1, 7);
  await page.goto(`/?fecha=${day1}`);
  await openFreeCell(page, 0, 1020); // Cancha 1, 17:00
  await createQuickClient(page, "Cliente E2E Editar");
  await page.getByLabel("Repetir semanalmente").check();
  await page.getByRole("button", { name: "Crear serie" }).click();
  await expect(page.getByText(/Serie creada: \d+ turnos/)).toBeVisible();

  // se cobra la primera ocurrencia
  const first = page.getByTestId(/^booking-/).filter({ hasText: "Cliente E2E Editar" });
  await first.click();
  await page.getByRole("button", { name: "Cobrar" }).click();
  await expect(page.getByText("Pago registrado.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(first).toContainText("17:00–18:00");

  // editar la serie desde mañana: pasa a las 18:00
  await page.goto("/fijos");
  await page
    .getByRole("row")
    .filter({ hasText: "Cliente E2E Editar" })
    .getByRole("link", { name: "Ver" })
    .click();
  await page.getByLabel("Desde", { exact: true }).first().fill(day1);
  await page.locator("#se-start").selectOption("1080");
  await page.getByRole("button", { name: "Aplicar cambios" }).click();
  await expect(page.getByText(/Serie actualizada.*con pagos se mantuvieron/)).toBeVisible();

  // mañana (pagada) sigue a las 17:00; la semana siguiente ya está a las 18:00
  await page.goto(`/?fecha=${day1}`);
  await expect(
    page.getByTestId(/^booking-/).filter({ hasText: "Cliente E2E Editar" }),
  ).toContainText("17:00–18:00");
  await page.goto(`/?fecha=${day2}`);
  const later = page.getByTestId(/^booking-/).filter({ hasText: "Cliente E2E Editar" });
  await expect(later).toContainText("18:00–19:00");
  await expect(page.getByTestId("free-0-1020")).toBeVisible(); // el hueco de las 17:00 quedó libre
});

test("@mobile la grilla del día es usable en celular", async ({ page }) => {
  await login(page, "recepcion", "recepcion123");
  await page.goto(`/?fecha=${tomorrow()}`);
  const grid = page.getByTestId("day-grid");
  await expect(grid).toBeVisible();
  // sin scroll horizontal de la página: el scroll queda dentro de la grilla
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  await openFreeCell(page, 3, 1140); // 19:00, Cancha 4 (el resto del día puede estar bloqueado)
  await expect(page.getByRole("button", { name: "Crear turno" })).toBeVisible();
});

test("deuda: inscripción de torneo + buffet a cuenta se ven en el buffet y se cobran", async ({
  page,
}) => {
  const name = `Deudor E2E ${Date.now() % 100000}`;
  // el torneo y la inscripción los arma un rol que edita torneos; recepción sólo los ve
  await login(page, "admin", "admin123");
  await page.goto("/torneos");
  await page.getByRole("button", { name: "Nuevo torneo" }).click();
  await page.getByLabel("Nombre", { exact: true }).fill("Copa Deuda E2E");
  await page.getByRole("button", { name: "Crear torneo" }).click();
  await expect(page).toHaveURL(/\/torneos\/.+/);

  // jugador (cliente nuevo, alta rápida) inscripto en Single primera: $ 40.000 de lista
  const single = page.getByRole("form", { name: "Inscribir en single" });
  await single.getByRole("button", { name: "Crear cliente nuevo" }).click();
  await single.getByLabel("Nuevo cliente").fill(name);
  await single.getByRole("button", { name: "Guardar cliente" }).click();
  await expect(single.getByText(name).first()).toBeVisible(); // el cliente ya quedó elegido
  await single.getByLabel("Single primera").check();
  await single.getByRole("button", { name: "Inscribir", exact: true }).click();
  await expect(page.getByText(/Jugador inscripto/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Single primera" })).toContainText(name);
  await page.getByRole("button", { name: "Salir" }).click();

  // buffet (recepción): buscar al cliente -> debe la inscripción
  await login(page, "recepcion", "recepcion123");
  await page.goto("/buffet");
  const lookup = page.getByRole("region", { name: "Buscar cliente" });
  await lookup.getByPlaceholder("Buscar por nombre o teléfono…").fill(name);
  await lookup.getByRole("button", { name: new RegExp(name) }).click();
  await expect(page.getByTestId("lookup-debt")).toContainText("40.000");
  await page.getByRole("button", { name: "Ver qué debe" }).click();
  await expect(page.getByRole("list", { name: "Detalle de deuda" })).toContainText(
    "Inscripción Copa Deuda E2E · Single primera",
  );

  // venta a cuenta del cliente -> la deuda sube
  await page.getByLabel("Artículo", { exact: true }).fill("Gaseosa fiada");
  await page.getByLabel("Cantidad", { exact: true }).fill("2");
  await page.getByLabel("Precio unitario").fill("1000");
  await page.getByLabel("Medio de pago", { exact: true }).selectOption("A_CUENTA");
  await page.locator("#bf-client").fill(name);
  await page
    .getByRole("list", { name: "Resultados" })
    .getByRole("button", { name: new RegExp(name) })
    .click();
  await page.getByRole("button", { name: "Fiar al cliente" }).click();
  await expect(page.getByText("Venta cargada a la cuenta.")).toBeVisible();
  await expect(page.getByTestId("lookup-debt")).toContainText("42.000");

  // cobrar el buffet pendiente -> queda sólo la inscripción
  await page.getByRole("button", { name: "Cobrar buffet pendiente" }).click();
  // el cobro pide confirmar con monto y medio a la vista
  await expect(page.getByText(/¿Cobrar \$ 2\.000 en Efectivo\?/)).toBeVisible();
  await page.getByRole("button", { name: "Confirmar" }).click();
  await expect(page.getByTestId("lookup-debt")).toContainText("40.000");
  await expect(page.getByTestId("lookup-debt")).not.toContainText("42.000");
  await page.getByRole("button", { name: "Salir" }).click();

  // caja: el cobro entra bajo Buffet (3.000 de la venta anterior + 2.000)
  await login(page, "admin", "admin123");
  await page.goto("/caja");
  await expect(page.getByTestId("caja-buffet")).toContainText("5.000");
});

test("@mobile el buscador de cliente del buffet entra en la pantalla del celular", async ({
  page,
}) => {
  await login(page, "recepcion", "recepcion123");
  await page.goto("/buffet");
  const lookup = page.getByRole("region", { name: "Buscar cliente" });
  await expect(lookup).toBeVisible();
  await lookup.getByPlaceholder("Buscar por nombre o teléfono…").fill("Deudor E2E");
  await lookup
    .getByRole("button", { name: /Deudor E2E/ })
    .first()
    .click();
  await expect(page.getByTestId("lookup-debt")).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  await expect(page.getByRole("link", { name: "Ver ficha" })).toBeVisible();
});

test("partidos de torneo desde la grilla: torneo mensual en verde oscuro y el mismo nombre reutiliza el torneo", async ({
  page,
}) => {
  await login(page, "recepcion", "recepcion123");
  const day = addDays(tomorrow(), 3);
  await page.goto(`/?fecha=${day}`);
  await openFreeCell(page, 1, 600);
  await page.getByLabel("Tipo", { exact: true }).selectOption({ label: "Torneo mensual" });
  // sin cliente ni precio
  await expect(page.getByLabel("Precio", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Crear cliente nuevo" })).toHaveCount(0);
  await page.getByLabel("Nombre del torneo").fill("Torneo Verde E2E");
  await page.getByLabel("Categoría").fill("damas +40A");
  await page.getByLabel("Jugadores").fill("Pérez / Gómez vs Díaz / Ruiz");
  await page.getByLabel("Duración").selectOption({ label: "1:30 h" });
  await page.getByRole("button", { name: "Crear turno" }).click();
  await expect(page.getByText("Partido cargado.")).toBeVisible();

  // el bloque muestra hora, categoría y jugadores; el torneo y el horario completo van en el tooltip
  const block = page.getByTestId(/^booking-/).filter({ hasText: "10:00 · damas +40A" });
  await expect(block).toBeVisible();
  await expect(block).toHaveCSS("background-color", "rgb(56, 118, 29)");
  await expect(block).toContainText("Pérez / Gómez vs Díaz / Ruiz");
  await expect(block).toHaveAttribute("title", /^Torneo Verde E2E · damas \+40A/);
  // el rótulo es el del formato, no "Torneo single/doble"
  await expect(block).toHaveAttribute("title", /10:00–11:30 · Torneo mensual/);
  await expect(block).not.toHaveAttribute("title", /single\/doble/);
  await expect(block).not.toContainText("single/doble");

  // segundo partido con el nombre en otra capitalización: reutiliza el torneo
  await openFreeCell(page, 2, 600);
  await page.getByLabel("Tipo", { exact: true }).selectOption({ label: "Torneo mensual" });
  await page.getByLabel("Nombre del torneo").fill("torneo VERDE e2e ");
  await page.getByLabel("Categoría").fill("final");
  await page.getByRole("button", { name: "Crear turno" }).click();
  await expect(page.getByText("Partido cargado.")).toHaveCount(1);
  const second = page.getByTestId(/^booking-/).filter({ hasText: "10:00 · final" });
  await expect(second).toBeVisible();
  await expect(second).toHaveAttribute("title", /^Torneo Verde E2E · final/);

  await page.goto("/torneos");
  await expect(page.getByText("Torneo Verde E2E", { exact: true })).toHaveCount(1);
  await expect(page.getByText(/verde e2e/i)).toHaveCount(1);
});

test("la grilla muestra las 4 canchas en 1366 y 820 px aunque el partido tenga un nombre larguísimo", async ({
  page,
}) => {
  await login(page, "recepcion", "recepcion123");
  const day = addDays(tomorrow(), 5);
  await page.goto(`/?fecha=${day}`);
  await openFreeCell(page, 0, 600);
  await page.getByLabel("Tipo", { exact: true }).selectOption({ label: "Torneo mensual" });
  // el nombre temporal es sólo del «Turno del día»: no aparece en los partidos de torneo
  await expect(page.getByLabel("Nombre temporal (opcional)")).toHaveCount(0);
  await page
    .getByLabel("Nombre del torneo")
    .fill("Mensual Octubre Categoría Segunda Copa Intercolegial de Primavera");
  await page.getByLabel("Categoría").fill("Segunda damas +40A");
  await page.getByLabel("Jugadores").fill("Gómez / Ruiz vs Díaz / Fernández (semifinal)");
  await page.getByRole("button", { name: "Crear turno" }).click();
  await expect(page.getByText("Partido cargado.")).toBeVisible();
  const block = page.getByTestId(/^booking-/).filter({ hasText: "Segunda damas +40A" });
  await expect(block).toBeVisible();
  // el texto completo queda disponible como tooltip
  await expect(block).toHaveAttribute(
    "title",
    /^Mensual Octubre Categoría Segunda Copa Intercolegial de Primavera · Segunda damas \+40A/,
  );
  await expect(block).toHaveAttribute("title", /Gómez \/ Ruiz vs Díaz \/ Fernández \(semifinal\)/);
  // y la categoría y los jugadores también se ven escritos en el bloque
  const visible = block.getByTestId(/^tournament-text-/);
  await expect(visible).toContainText("Segunda damas +40A");
  await expect(visible).toContainText("Gómez / Ruiz vs Díaz / Fernández (semifinal)");

  // sin resultado, el bloque invita a cargarlo; el botón está en el detalle
  await expect(block.getByTestId(/^tournament-noresult-/)).toContainText("Cargar resultado");
  await block.click();
  await page.getByRole("button", { name: "Cargar resultado" }).click();
  const resultado = page.getByLabel("Resultado", { exact: true });
  await expect(resultado).toHaveAttribute("placeholder", "Apellido Ganador 6/4 6/4");
  await resultado.fill("Gómez 6/4 6/4");
  await page.getByRole("button", { name: "Guardar resultado" }).click();
  await expect(page.getByText("Resultado guardado.")).toBeVisible();
  await page.keyboard.press("Escape");
  // el resultado aparece en una línea debajo, en la reserva
  await expect(block.getByTestId(/^tournament-result-/)).toHaveText("Resultado: Gómez 6/4 6/4");

  for (const [width, height] of [
    [1366, 900],
    [820, 1180],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto(`/?fecha=${day}`);
    const grid = page.getByTestId("day-grid");
    await expect(grid).toBeVisible();
    for (let n = 1; n <= 4; n++) {
      const head = grid.getByText(`Cancha ${n}`, { exact: true });
      const box = await head.boundingBox();
      expect(box, `Cancha ${n} a ${width}px`).not.toBeNull();
      expect(box!.x + box!.width, `Cancha ${n} dentro del ancho a ${width}px`).toBeLessThanOrEqual(
        width,
      );
    }
    const { scrollW, clientW } = await grid.evaluate((g) => ({
      scrollW: g.scrollWidth,
      clientW: g.clientWidth,
    }));
    expect(scrollW).toBeLessThanOrEqual(clientW + 1);
  }
});

test("«Nuevo turno» abre el diálogo con la primera cancha libre", async ({ page }) => {
  await login(page, "recepcion", "recepcion123");
  await page.goto(`/?fecha=${addDays(tomorrow(), 9)}`); // día sin turnos: primera cancha, apertura
  await page.getByRole("button", { name: "Nuevo turno" }).click();
  await expect(page.getByRole("heading", { name: "Nuevo turno" })).toBeVisible();
  await expect(page.getByLabel("Cancha", { exact: true })).toHaveValue(/.+/);
  const court = page.getByLabel("Cancha", { exact: true });
  await expect(court.locator("option:checked")).toHaveText("Cancha 1");
  // la celda libre también se ve (aunque sea tenue) en pantallas táctiles
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("free-0-600")).not.toHaveCSS("color", "rgba(0, 0, 0, 0)");
});

test("el 404 está en español y vuelve a Hoy", async ({ page }) => {
  await login(page, "recepcion", "recepcion123");
  await page.goto("/clientes/no-existe-este-id");
  await expect(page.getByRole("heading", { name: "No encontramos esa página" })).toBeVisible();
  await expect(page.getByText(/This page could not be found/)).toHaveCount(0);
  await page.getByRole("link", { name: "Volver a Hoy" }).click();
  await expect(page).toHaveURL(/\/$/);
});

test("@mobile la barra inferior llega a Buffet y Clientes, y «Más» trae el resto según el rol", async ({
  page,
}) => {
  await login(page, "recepcion", "recepcion123");
  const nav = page.getByRole("navigation", { name: "Principal" });
  await expect(nav).toBeVisible();
  await expect(nav.getByRole("link", { name: "Hoy" })).toHaveAttribute("aria-current", "page");
  await nav.getByRole("link", { name: "Buffet" }).click();
  await expect(page).toHaveURL(/\/buffet$/);
  await expect(nav.getByRole("link", { name: "Buffet" })).toHaveAttribute("aria-current", "page");
  await nav.getByRole("link", { name: "Clientes" }).click();
  await expect(page).toHaveURL(/\/clientes$/);
  await nav.getByRole("button", { name: "Más" }).click();
  const more = page.getByRole("dialog", { name: "Más secciones" });
  await expect(more.getByRole("link", { name: "Semana" })).toBeVisible();
  await expect(more.getByRole("link", { name: "Torneos" })).toBeVisible();
  await expect(more.getByRole("link", { name: "Fijos" })).toBeVisible();
  await expect(more.getByRole("link", { name: "Clases" })).toBeVisible();
  for (const name of ["Caja", "Reportes", "Config", "Profesores"]) {
    await expect(more.getByRole("link", { name })).toHaveCount(0);
  }
  await more.getByRole("link", { name: "Semana" }).click();
  await expect(page).toHaveURL(/\/semana/);
});

test("@mobile el buffet muestra primero la venta y su barra de total no pisa la navegación", async ({
  page,
}) => {
  await login(page, "recepcion", "recepcion123");
  await page.goto("/buffet");
  const item = page.getByLabel("Artículo", { exact: true });
  const lookup = page.getByRole("region", { name: "Buscar cliente" });
  await expect(item).toBeVisible();
  const itemBox = (await item.boundingBox())!;
  const lookupBox = (await lookup.boundingBox())!;
  expect(itemBox.y).toBeLessThan(lookupBox.y);
  // sin búsqueda no hay lista de clientes
  await expect(lookup.getByRole("list", { name: "Resultados" })).toHaveCount(0);
  // "Total + Registrar venta" visible y por encima de la barra de navegación
  const submit = page.getByRole("button", { name: "Registrar venta" });
  await expect(submit).toBeInViewport();
  const navBox = (await page.getByRole("navigation", { name: "Principal" }).boundingBox())!;
  const submitBox = (await submit.boundingBox())!;
  expect(submitBox.y + submitBox.height).toBeLessThanOrEqual(navBox.y + 1);
});

test("recepción ve sólo Hoy, Semana, Buffet, Precios, Clientes, Fijos, Clases y Torneos, en ese orden", async ({
  page,
}) => {
  await login(page, "recepcion", "recepcion123");
  const nav = page.getByRole("navigation", { name: "Principal" });
  await expect(nav.getByRole("link")).toHaveText([
    "Hoy",
    "Semana",
    "Buffet",
    "Precios",
    "Clientes",
    "Fijos",
    "Clases",
    "Torneos",
  ]);
});

test("torneo por equipos: con 3 canchas el encuentro se carga en Cancha 1, 2 y 3 de una vez", async ({
  page,
}) => {
  await login(page, "recepcion", "recepcion123");
  const day = addDays(tomorrow(), 4);
  await page.goto(`/?fecha=${day}`);
  await openFreeCell(page, 0, 900); // Cancha 1, 15:00
  await page.getByLabel("Tipo", { exact: true }).selectOption({ label: "Torneo por equipos" });
  await expect(page.getByLabel("Canchas", { exact: true })).toHaveValue("3");
  await expect(page.getByText("Ocupa: Cancha 1, Cancha 2, Cancha 3")).toBeVisible();
  await page.getByLabel("Nombre del torneo").fill("Copa Equipos E2E");
  await page.getByLabel("Equipo local").fill("Caballeros +14 B");
  await createQuickClient(page, "Capitán E2E"); // la localía queda como deuda del capitán del equipo
  await page.getByLabel("Categoría").fill("caballeros +14b");
  await page.getByLabel("Duración").selectOption({ label: "3:00 h" });
  await page.getByRole("button", { name: "Crear turno" }).click();
  await expect(page.getByText(/Encuentro cargado en Cancha 1, Cancha 2, Cancha 3/)).toBeVisible();
  await expect(
    page.getByTestId(/^booking-/).filter({ hasText: "Copa Equipos E2E · caballeros +14b" }),
  ).toHaveCount(3);
});

test("no se indexa: robots.txt lo prohíbe y las respuestas llevan noindex y cabeceras de seguridad", async ({
  request,
}) => {
  const robots = await request.get("/robots.txt");
  expect(robots.status()).toBe(200);
  expect(await robots.text()).toContain("Disallow: /");
  const login = await request.get("/login");
  const h = login.headers();
  expect(h["x-robots-tag"]).toContain("noindex");
  expect(h["x-frame-options"]).toBe("DENY");
  expect(h["x-content-type-options"]).toBe("nosniff");
  expect(h["strict-transport-security"]).toContain("max-age");
});

test("Anulada: el admin bloquea una cancha con un motivo, se ve en rojo y recepción no puede crearla", async ({
  page,
}) => {
  await login(page, "admin", "admin123");
  await page.goto(`/?fecha=${tomorrow()}`);
  await openFreeCell(page, 3, 660);
  await page.getByLabel("Tipo").selectOption("ANULADA");
  // sin cliente, profesor ni precio: sólo el motivo
  await expect(page.getByLabel("Precio")).toHaveCount(0);
  await expect(page.getByLabel("Profesor")).toHaveCount(0);
  await page.getByLabel("Motivo").fill("Lluvia fuerte");
  await page.getByRole("button", { name: "Crear turno" }).click();
  const block = page.getByRole("button", { name: /Lluvia fuerte/ });
  await expect(block).toBeVisible();
  await block.click();
  await expect(page.getByRole("heading", { name: "Anulada" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Pagos" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.context().clearCookies();
  await login(page, "recepcion", "recepcion123");
  await page.goto(`/?fecha=${tomorrow()}`);
  await openFreeCell(page, 3, 780);
  await expect(page.getByLabel("Tipo").locator("option", { hasText: "Anulada" })).toHaveCount(0);
});

test("torneo mensual: single con descuento en la segunda categoría y pareja de dobles", async ({
  page,
}) => {
  const a = `Single E2E ${Date.now() % 100000}`;
  const b = `Pareja A E2E ${Date.now() % 100000}`;
  const c = `Pareja B E2E ${Date.now() % 100000}`;
  await login(page, "admin", "admin123");
  await page.goto("/torneos");
  await page.getByRole("button", { name: "Nuevo torneo" }).click();
  await page.getByLabel("Nombre", { exact: true }).fill("Mensual Categorías E2E");
  await page.getByRole("button", { name: "Crear torneo" }).click();
  await expect(page).toHaveURL(/\/torneos\/.+/);

  const quick = async (form: ReturnType<typeof page.getByRole>, name: string) => {
    await form.getByRole("button", { name: "Crear cliente nuevo" }).first().click();
    await form.getByLabel("Nuevo cliente").fill(name);
    await form.getByRole("button", { name: "Guardar cliente" }).click();
    await expect(form.getByText(name).first()).toBeVisible();
  };

  const single = page.getByRole("form", { name: "Inscribir en single" });
  await quick(single, a);
  await single.getByLabel("Single primera").check();
  await single.getByLabel("Single segunda").check();
  await single.getByRole("button", { name: "Inscribir", exact: true }).click();
  await expect(page.getByText(/Jugador inscripto/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Single primera" })).toContainText("0 / $ 40.000");
  const segunda = page.getByRole("region", { name: "Single segunda" });
  await expect(segunda).toContainText("0 / $ 32.000");
  await expect(segunda).toContainText("20% off");

  const pair = page.getByRole("form", { name: "Inscribir pareja" });
  await pair.getByLabel("Modalidad").selectOption("DOBLE_MIXTO");
  await pair.getByLabel("Categoría", { exact: true }).selectOption("INTERMEDIA");
  await quick(pair, b);
  await quick(pair, c);
  await pair.getByRole("button", { name: "Inscribir pareja" }).click();
  await expect(page.getByText(/Pareja inscripta/)).toBeVisible();
  const mixto = page.getByRole("region", { name: "Doble mixto intermedia" });
  await expect(mixto).toContainText(`${b} · con ${c}`);
  await expect(mixto).toContainText(`${c} · con ${b}`);
  await expect(mixto).toContainText("$ 28.000");
});

test("Interparque: partido de 2 jugadores con el fijo por jugador, cada uno paga su parte", async ({
  page,
}) => {
  const a = `Ip A E2E ${Date.now() % 100000}`;
  const b = `Ip B E2E ${Date.now() % 100000}`;
  await login(page, "recepcion", "recepcion123");
  await page.goto(`/?fecha=${tomorrow()}`);
  await openFreeCell(page, 2, 600);
  await page.getByLabel("Tipo", { exact: true }).selectOption({ label: "Interparque" });
  // fijo por jugador de Config (12.000 por defecto); sin cliente ni profesor
  await expect(page.getByLabel("Precio por jugador")).toHaveValue("12000");
  await expect(page.getByLabel("Profesor")).toHaveCount(0);
  await page.getByRole("button", { name: "Crear turno" }).click();
  await page
    .getByRole("button", { name: /Interparque/ })
    .first()
    .click();

  const players = page.getByRole("region", { name: "Jugadores" });
  await expect(players).toContainText("(0/2)");
  for (const name of [a, b]) {
    await players.getByRole("button", { name: "Crear cliente nuevo" }).click();
    await players.getByLabel("Nuevo cliente").fill(name);
    await players.getByRole("button", { name: "Guardar cliente" }).click();
    await players.getByRole("button", { name: `Inscribir a ${name}` }).click();
    await expect(players).toContainText(name);
  }
  await expect(players).toContainText("(2/2)");
  await expect(players).toContainText("Partido completo");
  // cada jugador tiene su cobro
  await expect(
    page.getByRole("button", { name: `Cobrar a ${a}` }).or(page.getByText(`Cobrar a ${a}`)),
  ).toBeVisible();
  await expect(page.getByText(`Cobrar a ${b}`)).toBeVisible();
});

test("buffet: artículos con categoría, lista desplegable que filtra y venta cobrada con cliente", async ({
  page,
}) => {
  const cliente = `Cliente Buffet E2E ${Date.now() % 100000}`;
  await login(page, "admin", "admin123");
  await page.goto("/precios");

  // el administrador agrega un artículo con su categoría (en la solapa Precios)
  await page.getByRole("button", { name: "Agregar artículo" }).click();
  const alta = page.getByRole("form", { name: "Nuevo artículo" });
  await alta.getByLabel("Nombre").fill("Gaseosa Cola E2E");
  await alta.getByLabel("Precio").fill("2500");
  await alta.getByLabel("Categoría").fill("Bebidas E2E");
  await alta.getByRole("button", { name: "Agregar", exact: true }).click();
  await expect(page.getByText("Artículo agregado.")).toBeVisible();
  // al editar precios aparece agrupado bajo su categoría
  await expect(
    page.getByRole("region", { name: "Bebidas E2E" }).getByLabel("Nombre de Gaseosa Cola E2E"),
  ).toHaveValue("Gaseosa Cola E2E");
  await page.getByRole("button", { name: "Cerrar alta" }).click();
  await page.goto("/buffet");
  await expect(page.getByRole("button", { name: "Agregar artículo" })).toHaveCount(0);

  // la lista desplegable se filtra mientras se escribe y completa el precio
  await page.getByLabel("Artículo", { exact: true }).fill("cola e2");
  const lista = page.getByRole("listbox", { name: "Artículos" });
  await expect(lista).toBeVisible();
  await expect(lista.getByRole("option")).toHaveCount(1);
  await lista.getByRole("option", { name: /Gaseosa Cola E2E/ }).click();
  await expect(page.getByLabel("Precio unitario")).toHaveValue("2500");

  // venta cobrada con cliente: figura en las ventas del día
  const venta = page.locator("form").filter({ has: page.locator("#bf-item") });
  await venta.getByRole("button", { name: "Crear cliente nuevo" }).click();
  await venta.getByLabel("Nuevo cliente").fill(cliente);
  await venta.getByRole("button", { name: "Guardar cliente" }).click();
  await expect(venta.getByText(cliente).first()).toBeVisible();
  await venta.getByRole("button", { name: "Registrar venta" }).click();
  await expect(page.getByText("Venta registrada.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Ventas" })).toContainText(cliente);
});

test("aviso de contraseña inicial: se puede cerrar con la cruz y no vuelve a aparecer", async ({
  page,
}) => {
  await login(page, "recepcion", "recepcion123");
  const aviso = page.getByText(/Estás usando una contraseña inicial/);
  await expect(aviso).toBeVisible();
  await page.getByRole("button", { name: "Cerrar aviso" }).click();
  await expect(aviso).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Principal" })).toBeVisible();
  await expect(aviso).toHaveCount(0);
});

test("gastos: se anotan en la caja sin restar entradas y el reporte muestra el resultado", async ({
  page,
}) => {
  await login(page, "admin", "admin123");
  await page.goto("/caja");
  const entradaAntes = await page.getByTestId("caja-dia-total").innerText();
  const gastosAntes = parseInt(
    (await page.getByTestId("caja-gastos-total").innerText()).replace(/\D/g, "") || "0",
    10,
  );

  const form = page.getByRole("form", { name: "Nuevo gasto" });
  await form.getByLabel("Concepto").fill("Compra de pelotas E2E");
  await form.getByLabel("Monto").fill("4321");
  await form.getByLabel("Categoría").selectOption("MANTENIMIENTO");
  await form.getByRole("button", { name: "Anotar gasto" }).click();
  await expect(page.getByText("Gasto anotado.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Gastos" })).toContainText("Compra de pelotas E2E");
  await expect(page.getByTestId("caja-gastos-total")).toContainText(
    String(gastosAntes + 4321).replace(/\B(?=(\d{3})+(?!\d))/g, "."),
  );
  // las entradas no cambian: el gasto no se resta en la caja del día
  await expect(page.getByTestId("caja-dia-total")).toHaveText(entradaAntes);

  // en Reportes sí aparece la resta
  await page.goto("/reportes");
  await expect(page.getByRole("heading", { name: "Ingresos, gastos y resultado" })).toBeVisible();
  await expect(page.getByTestId("rev-expenses")).toContainText("4.321");
  await expect(page.getByText("Mantenimiento").first()).toBeVisible();
});

test("clientes: la lista se filtra mientras se escribe", async ({ page }) => {
  const nombre = `Zzfiltro${Date.now() % 100000}`;
  await login(page, "recepcion", "recepcion123");
  await page.goto("/clientes");
  await page.getByRole("button", { name: "Nuevo cliente" }).click();
  await page.getByLabel("Nombre").fill(nombre);
  await page.getByRole("button", { name: "Guardar" }).click();
  await page.goto("/clientes");
  await page.getByLabel("Buscar", { exact: true }).fill(nombre.slice(0, 9));
  await expect(page).toHaveURL(/q=Zzfiltro/);
  await expect(page.getByRole("link", { name: new RegExp(nombre) })).toBeVisible();
  await page.getByLabel("Buscar", { exact: true }).fill("noexisteesenombre");
  await expect(page.getByText("No se encontraron clientes.")).toBeVisible();
});

test("cobro: con un pago hecho, al cambiar el precio el saldo se recalcula y pagar justo no avisa «supera el saldo»", async ({
  page,
}) => {
  await login(page, "admin", "admin123");
  await page.goto(`/?fecha=${addDays(tomorrow(), 2)}`);
  await openFreeCell(page, 1, 840); // Cancha 2, 14:00
  await createQuickClient(page, "Cliente Precio E2E");
  await page.getByLabel("Precio", { exact: true }).fill("10000");
  await page.getByRole("button", { name: "Crear turno" }).click();
  await expect(page.getByText("Turno creado.")).toBeVisible();
  await page
    .getByTestId(/^booking-/)
    .filter({ hasText: "Cliente Precio E2E" })
    .click();

  // pago parcial de 4000
  const monto = page.getByLabel("Monto", { exact: true });
  await monto.fill("4000");
  await page.getByRole("button", { name: "Cobrar" }).click();
  await expect(page.getByText("Pago registrado.")).toBeVisible();

  // el precio baja a 7000: el saldo pasa a 3000 y el monto se actualiza solo
  await page.getByRole("button", { name: "Editar", exact: true }).click();
  await page.getByLabel("Nuevo precio").fill("7000");
  await page.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(page.getByText("Precio actualizado.")).toBeVisible();
  await expect(monto).toHaveValue("3000");
  await expect(page.getByText(/Supera el saldo/)).toHaveCount(0);

  // pagar justo deja el turno pago y el precio queda en 7000 (no en lo pagado + otra cosa)
  await page.getByRole("button", { name: "Cobrar" }).click();
  await expect(page.getByText("Pago registrado.")).toBeVisible();
  await expect(page.getByRole("definition").filter({ hasText: "$ 7.000" }).first()).toBeVisible();
});

test("planilla: el botón dice «Ir a hoy» fuera de hoy y «Hoy» en verde cuando estás en hoy", async ({
  page,
}) => {
  await login(page, "admin", "admin123");
  await page.goto(`/?fecha=${tomorrow()}`);
  const ir = page.getByRole("main").getByRole("link", { name: "Ir a hoy" });
  await expect(ir).toBeVisible();
  await ir.click();
  const hoy = page.getByRole("main").getByRole("link", { name: "Hoy", exact: true });
  await expect(hoy).toBeVisible();
  await expect(hoy).toHaveClass(/bg-green-700/);
  await expect(page.getByRole("link", { name: "Ir a hoy" })).toHaveCount(0);
});

test("turno: se puede cambiar el cliente asignado", async ({ page }) => {
  await login(page, "admin", "admin123");
  await page.goto(`/?fecha=${addDays(tomorrow(), 3)}`);
  await openFreeCell(page, 2, 720); // Cancha 3, 12:00
  await createQuickClient(page, "Cliente Antes E2E");
  await page.getByRole("button", { name: "Crear turno" }).click();
  await expect(page.getByText("Turno creado.")).toBeVisible();
  await page
    .getByTestId(/^booking-/)
    .filter({ hasText: "Cliente Antes E2E" })
    .click();
  await page.getByRole("button", { name: "Cambiar cliente" }).click();
  const editor = page.locator('div[aria-label="Cambiar cliente"]');
  await editor.getByRole("button", { name: "Crear cliente nuevo" }).click();
  await editor.getByLabel("Nuevo cliente").fill("Cliente Despues E2E");
  await editor.getByRole("button", { name: "Guardar cliente", exact: true }).click();
  await editor.getByRole("button", { name: "Guardar cambio de cliente" }).click();
  await expect(page.getByText("Cliente actualizado.")).toBeVisible();
  await expect(
    page.getByTestId(/^booking-/).filter({ hasText: "Cliente Despues E2E" }),
  ).toBeVisible();
});

test("turno del día: nombre temporal sin cliente; si se repite semanalmente exige cliente registrado", async ({
  page,
}) => {
  await login(page, "admin", "admin123");
  await page.goto(`/?fecha=${addDays(tomorrow(), 4)}`);
  await openFreeCell(page, 3, 600); // Cancha 4, 10:00
  await page.getByLabel("Nombre temporal (opcional)").fill("Juan Temporal E2E");
  await page.getByRole("button", { name: "Crear turno" }).click();
  await expect(page.getByText("Turno creado.")).toBeVisible();
  await expect(
    page.getByTestId(/^booking-/).filter({ hasText: "Juan Temporal E2E" }),
  ).toBeVisible();

  // repetir cada semana sin cliente registrado: no deja
  await openFreeCell(page, 3, 780);
  await page.getByLabel("Nombre temporal (opcional)").fill("Otro Temporal");
  await page.getByLabel("Repetir semanalmente").check();
  await expect(page.getByText("Los turnos fijos necesitan un cliente registrado.")).toBeVisible();
  await page.getByRole("button", { name: "Crear serie" }).click();
  await expect(
    page.getByText("Los turnos fijos necesitan un cliente registrado.").last(),
  ).toBeVisible();
});

test("clases: el administrador arma un grupo en dos canchas, carga alumnos y recepción cobra la mensualidad", async ({
  page,
  context,
}) => {
  const alumno = `Alumno Grupo E2E ${Date.now() % 100000}`;
  await login(page, "admin", "admin123");
  await page.goto("/profesores");
  await page.getByLabel("Nuevo profesor").fill("Profe Grupo E2E");
  await page.getByRole("button", { name: "Agregar" }).click();
  await expect(page.getByText("Profesor agregado.")).toBeVisible();
  await page.goto("/clases");
  await page.getByRole("button", { name: "Nuevo grupo" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Nombre del grupo").fill("Escuelita E2E");
  await form.getByLabel("Profesor").selectOption({ label: "Profe Grupo E2E" });
  await form.getByLabel("Cupo de alumnos").fill("6");
  await form.getByLabel("Mensualidad por alumno").fill("30000");
  await form.getByLabel("Días y horarios (texto)").fill("Miércoles 22 a 23");
  await form.getByLabel("Reservar canchas en la grilla para este grupo").check();
  const slot = form.getByTestId("gf-slot-0");
  await slot.getByLabel("Día").selectOption({ label: "Miércoles" });
  await slot.getByLabel("Desde").selectOption({ label: "22:00" });
  await slot.getByLabel("Hasta").selectOption({ label: "23:00" });
  // Cancha 3 y 4 (la primera viene marcada por defecto: se cambia)
  const canchas = slot.getByRole("group", { name: "Canchas" });
  await canchas.getByLabel("Cancha 1").uncheck();
  await canchas.getByLabel("Cancha 3").check();
  await canchas.getByLabel("Cancha 4").check();
  await form.getByRole("button", { name: "Crear grupo" }).click();
  await expect(page.getByText("Grupo creado.")).toBeVisible();

  const card = page.getByRole("region", { name: "Escuelita E2E" });
  await expect(card).toContainText("Cancha 3 y Cancha 4");
  await expect(card).toContainText("22:00–23:00");

  // alumno nuevo en el grupo
  await card.getByRole("button", { name: "Crear cliente nuevo" }).click();
  await card.getByLabel("Nuevo cliente").fill(alumno);
  await card.getByRole("button", { name: "Guardar cliente", exact: true }).click();
  await expect(page.getByText(`${alumno} agregado al grupo.`)).toBeVisible();
  await expect(card).toContainText(alumno);

  // recepción ve el grupo, sin armarlo, y cobra
  await context.clearCookies();
  await login(page, "recepcion", "recepcion123");
  await page.goto("/clases");
  await expect(page.getByRole("button", { name: "Nuevo grupo" })).toHaveCount(0);
  const vista = page.getByRole("region", { name: "Escuelita E2E" });
  await expect(vista).toContainText(alumno);
  await expect(vista.getByRole("button", { name: "Editar grupo" })).toHaveCount(0);
  await vista
    .getByRole("button", { name: /^Cobrar/ })
    .first()
    .click();
  await expect(page.getByText("Pago registrado.")).toBeVisible();
});

test("clases: un grupo sin canchas (solo nombre, horario en texto y alumnos)", async ({ page }) => {
  await login(page, "admin", "admin123");
  await page.goto("/profesores");
  await page.getByLabel("Nuevo profesor").fill("Profe Sin Cancha");
  await page.getByRole("button", { name: "Agregar" }).click();
  await expect(page.getByText("Profesor agregado.")).toBeVisible();
  await page.goto("/clases");
  await page.getByRole("button", { name: "Nuevo grupo" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Nombre del grupo").fill("Escuela menores E2E");
  await form.getByLabel("Profesor").selectOption({ label: "Profe Sin Cancha" });
  await form.getByLabel("Mensualidad por alumno").fill("20000");
  await form.getByLabel("Días y horarios (texto)").fill("Miércoles 17 a 18");
  await expect(form.getByTestId("gf-slot-0")).toHaveCount(0);
  await form.getByRole("button", { name: "Crear grupo" }).click();
  await expect(page.getByText("Grupo creado.")).toBeVisible();
  const card = page.getByRole("region", { name: "Escuela menores E2E" });
  await expect(card).toContainText("Miércoles 17 a 18");
});

test("precios: categorías desplegables, filtro de texto y botón de imprimir sólo para ADMIN", async ({
  page,
  context,
}) => {
  await login(page, "admin", "admin123");
  await page.goto("/precios");
  await page.getByRole("button", { name: "Agregar artículo" }).click();
  const alta = page.getByRole("form", { name: "Nuevo artículo" });
  await alta.getByLabel("Nombre").fill("Cuerda E2E");
  await alta.getByLabel("Precio").fill("5000");
  await alta.getByLabel("Categoría").fill("Cuerdas");
  await alta.getByRole("button", { name: "Agregar", exact: true }).click();
  await expect(page.getByText("Artículo agregado.")).toBeVisible();

  await page.goto("/precios");
  const cuerdas = page.getByRole("button", { name: /^Cuerdas/ });
  await expect(cuerdas).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("Cuerda E2E")).toBeHidden();
  await cuerdas.click();
  await expect(page.getByText("Cuerda E2E")).toBeVisible();
  await cuerdas.click();
  await page.getByLabel("Buscar en la lista de precios").fill("cuerda e2e");
  await expect(page.getByText("Cuerda E2E")).toBeVisible();
  await expect(page.getByRole("button", { name: "Imprimir / PDF" })).toBeVisible();

  await context.clearCookies();
  await login(page, "recepcion", "recepcion123");
  await page.goto("/precios");
  await expect(page.getByRole("heading", { name: "Lista de precios" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Imprimir / PDF" })).toHaveCount(0);
});

test("cobro de un alquiler: 4 renglones de monto y medio, uno por jugador", async ({ page }) => {
  await login(page, "admin", "admin123");
  await page.goto(`/?fecha=${tomorrow()}`);
  await openFreeCell(page, 1, 840); // Cancha 2, 14:00
  await createQuickClient(page, "Cliente Cuatro Renglones");
  await page.getByRole("button", { name: "Crear turno" }).click();
  await expect(page.getByText("Turno creado.")).toBeVisible();
  await page
    .getByTestId(/^booking-/)
    .filter({ hasText: "Cliente Cuatro Renglones" })
    .click();

  const form = page.locator("form").filter({ has: page.getByLabel("Monto 4 (opcional)") });
  // uno obligatorio + tres opcionales, cada uno con su medio
  await expect(form.getByLabel("Monto", { exact: true })).toBeVisible();
  for (const n of [2, 3, 4]) {
    await expect(form.getByLabel(`Monto ${n} (opcional)`)).toBeVisible();
    await expect(form.getByLabel(`Medio ${n}`)).toBeVisible();
  }
  await form.getByLabel("Monto", { exact: true }).fill("1000");
  await form.getByLabel("Monto 2 (opcional)").fill("1500");
  await form.getByLabel("Medio 2").selectOption("MERCADOPAGO");
  await form.getByLabel("Monto 3 (opcional)").fill("500");
  await form.getByLabel("Monto 4 (opcional)").fill("250");
  await expect(form.getByTestId("pay-total")).toContainText("3.250");
  await form.getByRole("button", { name: "Cobrar" }).click();
  await expect(page.getByText("Pagos registrados.")).toBeVisible();
});

test("cobro: con seña, cargar más que el saldo toma el monto como nuevo total y cobra la diferencia", async ({
  page,
}) => {
  await login(page, "admin", "admin123");
  await page.goto(`/?fecha=${addDays(tomorrow(), 4)}`);
  await openFreeCell(page, 3, 840); // Cancha 4, 14:00
  await createQuickClient(page, "Cliente Total E2E");
  await page.getByLabel("Precio", { exact: true }).fill("10000");
  await page.getByRole("button", { name: "Crear turno" }).click();
  await expect(page.getByText("Turno creado.")).toBeVisible();
  await page
    .getByTestId(/^booking-/)
    .filter({ hasText: "Cliente Total E2E" })
    .click();

  const monto = page.getByLabel("Monto", { exact: true });
  await monto.fill("4000");
  await page.getByRole("button", { name: "Cobrar" }).click();
  await expect(page.getByText("Pago registrado.")).toBeVisible();

  // se alargó: el nuevo total es 15.000 → se cobran 11.000, no 15.000
  await monto.fill("15000");
  await expect(
    page.getByText(/pasa de \$ 10\.000 a \$ 15\.000 y se cobran \$ 11\.000/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cobrar" }).click();
  await expect(page.getByText("Pago registrado.")).toBeVisible();
  await expect(page.getByRole("definition").filter({ hasText: "$ 15.000" }).first()).toBeVisible();
});
