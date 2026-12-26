/** Jugadores de un partido de torneo: los cargados como jugadores más el texto libre (sin repetir). */
export function tournamentPlayers(b: {
  participants: { name: string }[];
  players?: string | null;
}): string {
  const names = b.participants.map((p) => p.name);
  const text = b.players?.trim();
  const loaded = names.join(" / ");
  if (!text) return loaded;
  if (!loaded) return text;
  return names.every((n) => text.toLowerCase().includes(n.toLowerCase()))
    ? text
    : `${loaded} · ${text}`;
}
