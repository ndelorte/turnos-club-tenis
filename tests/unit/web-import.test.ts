import { describe, expect, it } from "vitest";
import { bookingTypeLabel, MASTER_LABEL } from "@/domain/types";
import {
  buildClientIndex,
  clientsToCreate,
  homonymKeys,
  matchClientIds,
  personKey,
  planWebImport,
  suggestClientId,
  summarizePlan,
  titleCaseName,
  webEntryOf,
  webModality,
  type WebCategory,
  type WebEntry,
} from "@/domain/web-import";

const tariffs = {
  torneoSingle: 41000,
  torneoDoble: 29000,
  torneoDescuentoSingle: 10,
  masterSingle: 50000,
  masterDoble: 40000,
};

describe("cruce de nombres", () => {
  it("ignora orden, mayúsculas, tildes, comas y espacios", () => {
    expect(personKey("CASAL  Martin")).toBe(personKey("Martin Casal"));
    expect(personKey("Pérez, Ana")).toBe(personKey("ana perez"));
    expect(personKey("Ana")).not.toBe(personKey("Ana Pérez"));
  });

  it("devuelve todos los homónimos y ninguno si no hay", () => {
    const idx = buildClientIndex([
      { id: "1", name: "Martin Casal" },
      { id: "2", name: "Casal Martin" },
      { id: "3", name: "Otro Nombre" },
      { id: "4", name: "  " },
    ]);
    expect(matchClientIds(idx, "CASAL MARTIN")).toEqual(["1", "2"]);
    expect(matchClientIds(idx, "otro nombre")).toEqual(["3"]);
    expect(matchClientIds(idx, "Nadie Aca")).toEqual([]);
  });

  it("formato título", () => {
    expect(titleCaseName("CASAL  MARTIN")).toBe("Casal Martin");
    expect(titleCaseName("d'angelo-lópez ana")).toBe("D'Angelo-López Ana");
  });
});

describe("categorías y participantes de la web", () => {
  const cat = (name: string, type: "single" | "double", slug = ""): WebCategory => ({
    id: name,
    name,
    slug,
    type,
    displayOrder: 0,
  });

  it("modalidad: dobles con «mixto» es dobles mixto", () => {
    expect(webModality(cat("Single Caballeros +50", "single"))).toBe("SINGLE");
    expect(webModality(cat("Doble Caballeros Primera", "double"))).toBe("DOBLE");
    expect(webModality(cat("Doble Mixto Intermedia", "double"))).toBe("DOBLE_MIXTO");
    expect(webModality(cat("Doble X", "double", "mixto-intermedia-dobles"))).toBe("DOBLE_MIXTO");
  });

  it("single usa el jugador del participante o el nombre", () => {
    const a = webEntryOf(
      {
        id: "p1",
        category_id: "c",
        name: "x",
        player_id: "9",
        player_2_id: null,
        p1: { display_name: "CASAL MARTIN" },
      },
      "single",
    );
    expect(a.players).toEqual([{ key: "p:9", name: "CASAL MARTIN" }]);
    const b = webEntryOf(
      { id: "p2", category_id: "c", name: "Ana Gómez", player_id: null, player_2_id: null },
      "single",
    );
    expect(b.players[0].key).toBe(`n:${personKey("Ana Gómez")}`);
  });

  it("dobles: usa los jugadores o parte el nombre por « / »", () => {
    const a = webEntryOf(
      {
        id: "p",
        category_id: "c",
        name: "A / B",
        player_id: "1",
        player_2_id: "2",
        p1: { display_name: "Uno" },
        p2: { display_name: "Dos" },
      },
      "double",
    );
    expect(a.players.map((p) => p.name)).toEqual(["Uno", "Dos"]);
    const b = webEntryOf(
      {
        id: "q",
        category_id: "c",
        name: "Ana Gómez / Beto Ruiz",
        player_id: null,
        player_2_id: null,
      },
      "double",
    );
    expect(b.players.map((p) => p.name)).toEqual(["Ana Gómez", "Beto Ruiz"]);
    const c = webEntryOf(
      { id: "r", category_id: "c", name: "Solo", player_id: null, player_2_id: null },
      "double",
    );
    expect(c.players).toHaveLength(1);
  });
});

describe("plan de importación", () => {
  const cats: WebCategory[] = [
    { id: "s2", name: "Single Caballeros Segunda", slug: "s2", type: "single", displayOrder: 2 },
    { id: "s1", name: "Single Caballeros Primera", slug: "s1", type: "single", displayOrder: 1 },
    { id: "d1", name: "Doble Caballeros Primera", slug: "d1", type: "double", displayOrder: 3 },
  ];
  const pl = (k: string) => ({ key: k, name: k.toUpperCase() });
  const entries: WebEntry[] = [
    { participantId: "e1", categoryId: "s1", players: [pl("a")] },
    { participantId: "e2", categoryId: "s2", players: [pl("a")] },
    { participantId: "e3", categoryId: "s2", players: [pl("b")] },
    { participantId: "e4", categoryId: "d1", players: [pl("a"), pl("b")] },
  ];
  const base = {
    categories: cats,
    entries,
    importedIds: new Set<string>(),
    identity: (k: string) => k,
    alreadyIn: () => false,
    singlesBefore: () => 0,
    tariffs,
  };

  it("ordena por categoría, descuenta la segunda single y cobra dobles Master por jugador", () => {
    const rows = planWebImport(base);
    expect(rows.map((r) => r.participantId)).toEqual(["e1", "e2", "e3", "e4"]);
    expect(rows[0].players[0]).toMatchObject({ fee: 50000, discountPct: 0, externalId: "e1" });
    expect(rows[1].players[0]).toMatchObject({ listPrice: 50000, discountPct: 10, fee: 45000 });
    expect(rows[2].players[0].fee).toBe(50000);
    expect(rows[3].modality).toBe("DOBLE");
    expect(rows[3].players.map((p) => [p.externalId, p.fee, p.discountPct])).toEqual([
      ["e4:1", 40000, 0],
      ["e4:2", 40000, 0],
    ]);
    expect(summarizePlan(rows)).toEqual({
      nuevas: 4,
      importadas: 0,
      duplicadas: 0,
      incompletas: 0,
    });
  });

  it("cuenta las singles que el jugador ya tenía", () => {
    const rows = planWebImport({ ...base, singlesBefore: (k) => (k === "b" ? 1 : 0) });
    expect(rows[2].players[0]).toMatchObject({ discountPct: 10, fee: 45000 });
  });

  it("saltea lo ya importado, lo ya anotado en la categoría y las parejas incompletas", () => {
    const rows = planWebImport({
      ...base,
      entries: [
        ...entries,
        { participantId: "e5", categoryId: "d1", players: [pl("c")] },
        { participantId: "e6", categoryId: "d1", players: [pl("d"), pl("d")] },
      ],
      importedIds: new Set(["e1", "e4:2"]),
      alreadyIn: (k, c) => k === "b" && c === "Single Caballeros Segunda",
    });
    const st = Object.fromEntries(rows.map((r) => [r.participantId, r.status]));
    expect(st).toEqual({
      e1: "IMPORTADA",
      e2: "NUEVA",
      e3: "DUPLICADA",
      e4: "IMPORTADA",
      e5: "INCOMPLETA",
      e6: "INCOMPLETA",
    });
    // La única single nueva de «a» es la primera de esta corrida: sin descuento.
    expect(rows.find((r) => r.participantId === "e2")!.players[0].discountPct).toBe(0);
  });

  it("el mismo jugador dos veces en la misma categoría es duplicado", () => {
    const rows = planWebImport({
      ...base,
      entries: [
        { participantId: "x1", categoryId: "s1", players: [pl("a")] },
        { participantId: "x2", categoryId: "s1", players: [pl("a")] },
      ],
    });
    expect(rows.map((r) => r.status)).toEqual(["NUEVA", "DUPLICADA"]);
  });

  it("dos claves web que resuelven al mismo cliente comparten descuento y duplicado", () => {
    const who = (k: string) => (k === "a" || k === "a2" ? "c1" : k);
    const rows = planWebImport({
      ...base,
      identity: who,
      entries: [
        { participantId: "x1", categoryId: "s1", players: [pl("a")] },
        { participantId: "x2", categoryId: "s2", players: [pl("a2")] },
        { participantId: "x3", categoryId: "s2", players: [pl("a")] },
      ],
    });
    expect(rows.map((r) => r.status)).toEqual(["NUEVA", "NUEVA", "DUPLICADA"]);
    expect(rows[0].players[0].discountPct).toBe(0);
    expect(rows[1].players[0]).toMatchObject({ discountPct: 10, fee: 45000 });
  });

  it("usa la identidad para lo que ya tenía en el torneo", () => {
    const rows = planWebImport({
      ...base,
      identity: (k) => (k === "a" ? "c1" : `new:${k}`),
      alreadyIn: (who, c) => who === "c1" && c === "Single Caballeros Primera",
      singlesBefore: (who) => (who === "c1" ? 1 : 0),
    });
    const byId = Object.fromEntries(rows.map((r) => [r.participantId, r]));
    expect(byId.e1.status).toBe("DUPLICADA");
    // «a» ya tenía una single: la de Segunda lleva descuento.
    expect(byId.e2.players[0]).toMatchObject({ discountPct: 10, fee: 45000 });
  });

  it("una pareja cuyos dos jugadores resuelven al mismo cliente es incompleta", () => {
    const rows = planWebImport({
      ...base,
      identity: (k) => (k === "a" || k === "b" ? "c1" : k),
    });
    expect(rows.find((r) => r.participantId === "e4")!.status).toBe("INCOMPLETA");
  });

  it("homónimos: dos claves distintas con el mismo nombre; la misma clave repetida no lo es", () => {
    const keys = homonymKeys([
      { key: "p:1", name: "Ana Gómez" },
      { key: "p:2", name: "GOMEZ ana" },
      { key: "p:1", name: "Ana Gómez" },
      { key: "p:3", name: "Beto Ruiz" },
    ]);
    expect([...keys].sort()).toEqual(["p:1", "p:2"]);
    expect(
      homonymKeys([
        { key: "p:1", name: "A B" },
        { key: "p:1", name: "A B" },
      ]).size,
    ).toBe(0);
  });

  it("sugiere el cliente de la coincidencia única, salvo homónimos o varios clientes", () => {
    const idx = buildClientIndex([
      { id: "1", name: "Martin Casal" },
      { id: "2", name: "Ana Gómez" },
      { id: "3", name: "Gómez Ana" },
    ]);
    const none = new Set<string>();
    expect(suggestClientId(idx, { key: "p:1", name: "CASAL MARTIN" }, none)).toBe("1");
    expect(suggestClientId(idx, { key: "p:1", name: "CASAL MARTIN" }, new Set(["p:1"]))).toBeNull();
    expect(suggestClientId(idx, { key: "p:2", name: "Ana Gómez" }, none)).toBeNull(); // dos clientes
    expect(suggestClientId(idx, { key: "p:3", name: "Nadie Aca" }, none)).toBeNull();
  });

  it("cuenta un cliente a crear por clave, sin repetir", () => {
    expect(clientsToCreate(["a", "b", "a", "c"], (k) => k !== "c")).toBe(2);
    expect(clientsToCreate([], () => true)).toBe(0);
  });

  it("nombres inválidos de la web (vacíos o muy largos) dejan la pareja incompleta", () => {
    const long = "x".repeat(121);
    const e = webEntryOf(
      {
        id: "p",
        category_id: "c",
        name: "A / B",
        player_id: "1",
        player_2_id: "2",
        p1: { display_name: "  Ana   Gómez " },
        p2: { display_name: long },
      },
      "double",
    );
    expect(e.players.map((p) => p.name)).toEqual(["Ana Gómez"]);
    const f = webEntryOf(
      { id: "q", category_id: "c", name: long, player_id: null, player_2_id: null },
      "single",
    );
    expect(f.players).toEqual([]);
  });
});

describe("rótulo del turno de un torneo Master", () => {
  it("el mensual Master se rotula «Torneo Master»; el mensual común, no", () => {
    expect(bookingTypeLabel("TORNEO", "MENSUAL", true)).toBe(MASTER_LABEL);
    expect(bookingTypeLabel("TORNEO", "MENSUAL", false)).not.toBe(MASTER_LABEL);
    expect(bookingTypeLabel("TORNEO", "MENSUAL")).not.toBe(MASTER_LABEL);
    expect(bookingTypeLabel("TORNEO", "EQUIPOS", true)).not.toBe(MASTER_LABEL);
  });
});
