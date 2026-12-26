import { beforeAll, describe, expect, it } from "vitest";
import { addDays, monthOf, todayInClub } from "@/domain/time";
import { db } from "@/server/db";
import { cancelBooking, listDay } from "@/server/bookings";
import { createClient } from "@/server/clients";
import { createCoach } from "@/server/coaches";
import { addParticipant } from "@/server/classes";
import {
  addGroupStudent,
  createGroup,
  endGroup,
  listGroups,
  removeGroupStudent,
  updateGroup,
} from "@/server/groups";
import { clientBalance, registerPayment, seriesMonths } from "@/server/payments";
import { editSeriesFrom, extendHorizon, releaseDate } from "@/server/recurring";
import { AppError } from "@/server/errors";
import { saveSettings } from "@/server/settings";
import { setStudentPlan } from "@/server/student-plans";
import { seedTestDb } from "../helpers/fixtures";

let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let coachId: string;
beforeAll(async () => {
  ctx = await seedTestDb();
  coachId = (await createCoach(ctx.recep, { name: "Profe Grupos" })).id;
});
const err = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as AppError;
  }
  throw new Error("se esperaba un error");
};
const wd = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay();
const start = () => addDays(todayInClub(), 1);

describe("grupos de clase", () => {
  it("sólo ADMIN administra grupos; crea una serie por día y cancha y deja un solo horario principal", async () => {
    const [c1, c2] = ctx.courts;
    const day = start();
    const input = {
      name: "Entrenamiento Intermedio",
      coachId,
      capacity: 10,
      monthlyPrice: 30000,
      validFrom: day,
      slots: [
        { weekday: wd(day), startMin: 18 * 60, endMin: 19 * 60 + 30, courtIds: [c1.id, c2.id] },
      ],
    };
    expect((await err(createGroup(ctx.recep, input))).code).toBe("FORBIDDEN");
    const { groupId } = await createGroup(ctx.admin, input);
    const series = await db.recurringSeries.findMany({ where: { groupId } });
    expect(series).toHaveLength(2);
    expect(series.filter((s) => s.isHead)).toHaveLength(1);
    expect(series.find((s) => s.isHead)).toMatchObject({ billing: "MENSUAL", monthlyPrice: 30000 });
    expect(series.find((s) => !s.isHead)).toMatchObject({ billing: "POR_CLASE", price: 0 });
    // ambas canchas ocupadas el mismo día, con el nombre del grupo
    const rows = (await listDay(ctx.recep, day)).filter((b) => b.groupId === groupId);
    expect(rows.map((b) => b.courtName).sort()).toEqual([c1.name, c2.name].sort());
    expect(rows.every((b) => b.groupName === "Entrenamiento Intermedio")).toBe(true);
    const g = (await listGroups(ctx.recep)).find((x) => x.id === groupId)!;
    expect(g.slots).toHaveLength(1);
    expect(g.slots[0].courts).toHaveLength(2);
    expect(g.monthlyPrice).toBe(30000);
  });

  it("alumnos: se cargan en todas las canchas, deben la mensualidad una sola vez y recepción cobra", async () => {
    const [c1, c2] = ctx.courts;
    const day = addDays(todayInClub(), 2);
    const { groupId } = await createGroup(ctx.admin, {
      name: "Avanzado Test",
      coachId,
      capacity: 2,
      monthlyPrice: 25000,
      validFrom: day,
      slots: [{ weekday: wd(day), startMin: 10 * 60, endMin: 11 * 60, courtIds: [c1.id, c2.id] }],
    });
    const a = (await createClient(ctx.recep, { name: "Alumno Uno G" })).id;
    const b = (await createClient(ctx.recep, { name: "Alumno Dos G" })).id;
    const c = (await createClient(ctx.recep, { name: "Alumno Tres G" })).id;
    expect((await err(addGroupStudent(ctx.recep, { groupId, clientId: a }))).code).toBe(
      "FORBIDDEN",
    );
    await addGroupStudent(ctx.admin, { groupId, clientId: a });
    await addGroupStudent(ctx.admin, { groupId, clientId: b });
    expect((await err(addGroupStudent(ctx.admin, { groupId, clientId: c }))).message).toMatch(
      /cupo/,
    );
    expect((await err(addGroupStudent(ctx.admin, { groupId, clientId: a }))).message).toMatch(
      /ya está/,
    );

    // en la clase de cada cancha aparecen los dos alumnos
    const rows = (await listDay(ctx.recep, day)).filter((x) => x.groupId === groupId);
    expect(rows).toHaveLength(2);
    expect(rows.every((x) => x.participantCount === 2)).toBe(true);
    // no se administran desde la clase
    expect(
      (await err(addParticipant(ctx.recep, { bookingId: rows[0].id, clientId: c }))).message,
    ).toMatch(/pestaña Clases/);

    // la deuda del mes es una sola, aunque haya dos canchas
    const head = (await db.recurringSeries.findFirstOrThrow({ where: { groupId, isHead: true } }))
      .id;
    const month = monthOf(day);
    const months = await seriesMonths(ctx.recep, head);
    const mine = months.find((m) => m.clientId === a)!.months.find((m) => m.period === month)!;
    expect(mine).toMatchObject({ due: 25000, paid: 0 });
    // recepción cobra
    await registerPayment(ctx.recep, {
      amount: 25000,
      method: "EFECTIVO",
      seriesId: head,
      clientId: a,
      period: month,
    });
    const after = (await seriesMonths(ctx.recep, head)).find((m) => m.clientId === a)!;
    expect(after.months.find((m) => m.period === month)).toMatchObject({ paid: 25000 });
    expect((await clientBalance(ctx.recep, a)).debt).toBe(0);

    // quitar al alumno lo saca de las clases que vienen
    await removeGroupStudent(ctx.admin, { groupId, clientId: b });
    const left = (await listDay(ctx.recep, day)).filter((x) => x.groupId === groupId);
    expect(left.every((x) => x.participantCount === 1)).toBe(true);
  });

  it("cancelar o liberar una clase la cancela/libera en todas las canchas del grupo", async () => {
    const [c1, c2] = ctx.courts;
    const day = addDays(todayInClub(), 3);
    const { groupId } = await createGroup(ctx.admin, {
      name: "Cancelable",
      coachId,
      capacity: 5,
      monthlyPrice: 1000,
      validFrom: day,
      slots: [{ weekday: wd(day), startMin: 9 * 60, endMin: 10 * 60, courtIds: [c1.id, c2.id] }],
    });
    const two = async () =>
      (await db.booking.findMany({ where: { date: day, series: { groupId } } })).map(
        (b) => b.status,
      );
    const [first] = await db.booking.findMany({ where: { date: day, series: { groupId } } });
    await releaseDate(ctx.recep, first.id);
    expect(await two()).toEqual(["LIBERADO", "LIBERADO"]);
    const next = addDays(day, 7);
    await extendHorizon({ upTo: next });
    const [other] = await db.booking.findMany({ where: { date: next, series: { groupId } } });
    await cancelBooking(ctx.recep, { id: other.id, reason: "lluvia" });
    expect(
      (await db.booking.findMany({ where: { date: next, series: { groupId } } })).map(
        (b) => b.status,
      ),
    ).toEqual(["CANCELADO", "CANCELADO"]);
  });

  it("editar horarios, profesor y cuota; las series del grupo no se editan sueltas", async () => {
    const [c1, c2, c3] = ctx.courts;
    const day = addDays(todayInClub(), 4);
    const { groupId } = await createGroup(ctx.admin, {
      name: "Editable",
      coachId,
      capacity: 8,
      monthlyPrice: 10000,
      validFrom: day,
      slots: [{ weekday: wd(day), startMin: 11 * 60, endMin: 12 * 60, courtIds: [c1.id] }],
    });
    const head = await db.recurringSeries.findFirstOrThrow({ where: { groupId, isHead: true } });
    expect(
      (
        await err(
          editSeriesFrom(ctx.admin, {
            seriesId: head.id,
            fromDate: day,
            startMin: 600,
            endMin: 660,
          }),
        )
      ).message,
    ).toMatch(/pestaña Clases/);
    const coach2 = (await createCoach(ctx.recep, { name: "Otro Profe G" })).id;
    // se suma una segunda cancha, otro día y cambia profesor, cupo y cuota
    const other = addDays(day, 1);
    await updateGroup(ctx.admin, {
      groupId,
      name: "Editable 2",
      coachId: coach2,
      capacity: 9,
      monthlyPrice: 12000,
      slots: [
        { weekday: wd(day), startMin: 11 * 60, endMin: 12 * 60, courtIds: [c1.id, c2.id] },
        { weekday: wd(other), startMin: 15 * 60, endMin: 16 * 60, courtIds: [c3.id] },
      ],
    });
    const series = await db.recurringSeries.findMany({ where: { groupId, active: true } });
    expect(series).toHaveLength(3);
    expect(series.every((s) => s.coachId === coach2 && s.capacity === 9)).toBe(true);
    expect(series.filter((s) => s.isHead)).toHaveLength(1);
    const g = (await listGroups(ctx.recep)).find((x) => x.id === groupId)!;
    expect(g).toMatchObject({ name: "Editable 2", monthlyPrice: 12000 });
    expect(g.slots).toHaveLength(2);

    // quitar el horario principal pasa la cuota, los pagos y el roster al que queda
    const a = (await createClient(ctx.recep, { name: "Alumno Editable" })).id;
    await addGroupStudent(ctx.admin, { groupId, clientId: a });
    const month = monthOf(day);
    const oldHead = series.find((s) => s.isHead)!;
    await registerPayment(ctx.recep, {
      amount: 5000,
      method: "EFECTIVO",
      seriesId: oldHead.id,
      clientId: a,
      period: month,
    });
    await updateGroup(ctx.admin, {
      groupId,
      slots: [{ weekday: wd(other), startMin: 15 * 60, endMin: 16 * 60, courtIds: [c3.id] }],
    });
    const live = await db.recurringSeries.findMany({ where: { groupId, active: true } });
    expect(live).toHaveLength(1);
    expect(live[0].isHead).toBe(true);
    const fee = (await seriesMonths(ctx.recep, live[0].id)).find((m) => m.clientId === a)!;
    expect(fee.months.find((m) => m.period === month)).toMatchObject({ due: 12000, paid: 5000 });

    // baja del grupo
    await endGroup(ctx.admin, { groupId });
    expect((await listGroups(ctx.recep)).some((x) => x.id === groupId)).toBe(false);
  });
});

describe("grupos sin canchas", () => {
  it("se crean sin horarios con cancha: no ocupan la grilla, cobran la cuota y se pueden dar de baja", async () => {
    const before = await db.booking.count();
    const { groupId } = await createGroup(ctx.admin, {
      name: "Escuelita sin cancha",
      coachId,
      capacity: 2,
      monthlyPrice: 25000,
      schedule: " Sábados 11 a 12 ",
    });
    await extendHorizon({});
    expect(await db.booking.count()).toBe(before);
    const a = await createClient(ctx.recep, { name: "Alumno Sin Cancha A" });
    const b = await createClient(ctx.recep, { name: "Alumno Sin Cancha B" });
    const c = await createClient(ctx.recep, { name: "Alumno Sin Cancha C" });
    await addGroupStudent(ctx.admin, { groupId, clientId: a.id });
    await addGroupStudent(ctx.admin, { groupId, clientId: b.id });
    expect((await err(addGroupStudent(ctx.admin, { groupId, clientId: c.id }))).code).toBe(
      "VALIDATION",
    );
    expect((await clientBalance(ctx.recep, a.id)).debt).toBe(25000);
    const g = (await listGroups(ctx.recep)).find((x) => x.id === groupId)!;
    expect(g).toMatchObject({ schedule: "Sábados 11 a 12", offGrid: true, studentCount: 2 });
    expect(g.slots).toEqual([]);
    // editar el texto del horario sí; agregar canchas, no
    await updateGroup(ctx.admin, { groupId, schedule: "Sábados 10 a 11" });
    expect(
      (
        await err(
          updateGroup(ctx.admin, {
            groupId,
            slots: [{ weekday: 1, startMin: 600, endMin: 660, courtIds: [ctx.courts[0].id] }],
          }),
        )
      ).code,
    ).toBe("VALIDATION");
    await endGroup(ctx.admin, { groupId });
    expect((await listGroups(ctx.recep)).some((x) => x.id === groupId)).toBe(false);
  });
});

describe("frecuencia semanal del alumno", () => {
  it("sólo ADMIN la carga; la cuota sale del plan, sigue al precio de Config y no toca lo cobrado", async () => {
    await saveSettings(ctx.admin, { plan_2dias: "40000", plan_3dias: "55000" });
    const { groupId } = await createGroup(ctx.admin, {
      name: "Entrenamiento por frecuencia",
      coachId,
      capacity: 10,
      monthlyPrice: 30000,
      schedule: "Lun y Mié 18 a 19",
    });
    const a = await createClient(ctx.recep, { name: "Alumno Frecuencia A" });
    const b = await createClient(ctx.recep, { name: "Alumno Frecuencia B" });
    const out = await createClient(ctx.recep, { name: "No Alumno" });
    await addGroupStudent(ctx.admin, { groupId, clientId: a.id });
    await addGroupStudent(ctx.admin, { groupId, clientId: b.id });
    const seriesId = (await listGroups(ctx.admin)).find((g) => g.id === groupId)!.headSeriesId;
    const month = monthOf(todayInClub());

    expect(
      (await err(setStudentPlan(ctx.recep, { seriesId, clientId: a.id, timesPerWeek: 2 }))).code,
    ).toBe("FORBIDDEN");
    expect(
      (await err(setStudentPlan(ctx.admin, { seriesId, clientId: out.id, timesPerWeek: 2 }))).code,
    ).toBe("VALIDATION");
    // plan sin precio en Config
    expect(
      (await err(setStudentPlan(ctx.admin, { seriesId, clientId: a.id, timesPerWeek: 1 }))).message,
    ).toMatch(/Config/);

    await setStudentPlan(ctx.admin, { seriesId, clientId: a.id, timesPerWeek: 2 });
    const fees = await seriesMonths(ctx.recep, seriesId);
    const feeA = fees.find((x) => x.clientId === a.id)!;
    const feeB = fees.find((x) => x.clientId === b.id)!;
    expect(feeA.timesPerWeek).toBe(2);
    expect(feeA.months.find((m) => m.period === month)!.due).toBe(40000);
    // sin frecuencia: la cuota del grupo
    expect(feeB.timesPerWeek).toBeNull();
    expect(feeB.months.find((m) => m.period === month)!.due).toBe(30000);
    expect((await clientBalance(ctx.recep, a.id)).debt).toBe(40000);

    // recepción cobra el mes con el valor de la frecuencia
    await registerPayment(ctx.recep, {
      seriesId,
      clientId: a.id,
      period: month,
      amount: 40000,
      method: "EFECTIVO",
    });
    expect((await clientBalance(ctx.recep, a.id)).debt).toBe(0);

    // subir el precio del plan en Config: el mes ya cobrado queda como estaba y el nuevo precio
    // rige desde el mes que viene
    await saveSettings(ctx.admin, { plan_2dias: "45000" });
    const next = monthOf(addDays(`${month}-01`, 31));
    const after = (await seriesMonths(ctx.recep, seriesId)).find((x) => x.clientId === a.id)!;
    expect(after.months.find((m) => m.period === month)).toMatchObject({ due: 40000, paid: 40000 });
    expect(after.months.find((m) => m.period === next)!.due).toBe(45000);
    expect((await clientBalance(ctx.recep, a.id)).debt).toBe(0);

    // pasar a 3 veces y volver a «sin cargar»
    await setStudentPlan(ctx.admin, { seriesId, clientId: b.id, timesPerWeek: 3 });
    expect((await clientBalance(ctx.recep, b.id)).debt).toBe(55000);
    await setStudentPlan(ctx.admin, { seriesId, clientId: b.id, timesPerWeek: null });
    expect((await clientBalance(ctx.recep, b.id)).debt).toBe(30000);
    expect(
      await db.auditLog.count({ where: { action: "STUDENT_PLAN_SET", entityId: seriesId } }),
    ).toBe(3);
  });
});
