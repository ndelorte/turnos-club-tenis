/** Palabras con las que arranca cualquier intento de adivinar una clave de este sistema. */
const COMMON_WORDS = [
  "admin",
  "administrador",
  "administracion",
  "recepcion",
  "coordinadora",
  "coordinacion",
  "usuario",
  "password",
  "contrasena",
  "clave",
  "club",
  "parque",
  "tenis",
  "cancha",
  "canchas",
  "turno",
  "turnos",
  "hola",
  "qwerty",
  "qwertyuiop",
  "asdf",
  "asdfghjkl",
  "abc",
  "abcd",
];

const normalize = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();

const onlyLetters = (s: string) => s.replace(/\P{L}/gu, "");

/**
 * ¿La contraseña es de las primeras que se probarían? Sin mirar tildes ni mayúsculas:
 * - no tiene ninguna letra (12345678, un DNI, una fecha);
 * - repite un solo carácter;
 * - sus letras son sólo el usuario o palabras comunes, una detrás de otra, aunque haya números,
 *   signos o espacios en el medio (recepcion2026!, Club Tenis 123).
 */
export function isGuessablePassword(password: string, username: string): boolean {
  const p = normalize(password);
  const letters = onlyLetters(p);
  if (!letters || /^(.)\1*$/u.test(p)) return true;
  const words = [onlyLetters(normalize(username)), ...COMMON_WORDS].filter(Boolean);
  // Posiciones a las que se llega pegando palabras. Cada una se visita una sola vez: una expresión
  // regular con palabras repetidas ((admin|admin)+) puede tardar un tiempo exponencial.
  const reached = new Set([0]);
  for (const at of reached)
    for (const w of words) if (letters.startsWith(w, at)) reached.add(at + w.length);
  return reached.has(letters.length);
}
