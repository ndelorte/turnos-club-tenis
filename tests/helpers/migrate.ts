import fs from "node:fs";
import path from "node:path";

/** Divide un migration.sql en sentencias (respeta cuerpos de CREATE TRIGGER ... END;). */
export function splitSql(sql: string): string[] {
  const out: string[] = [];
  let buf: string[] = [];
  let inTrigger = false;
  for (const raw of sql.split("\n")) {
    const line = raw.trimEnd();
    if (!buf.length && (line.trim() === "" || line.trim().startsWith("--"))) continue;
    buf.push(line);
    if (!inTrigger && /^\s*CREATE TRIGGER/i.test(buf[0])) inTrigger = true;
    const done = inTrigger ? line.trim() === "END;" : line.endsWith(";");
    if (done) {
      out.push(buf.join("\n"));
      buf = [];
      inTrigger = false;
    }
  }
  return out;
}

export function migrationStatements(root = process.cwd()): string[] {
  const dir = path.join(root, "prisma", "migrations");
  const names = fs
    .readdirSync(dir)
    .filter((n) => fs.statSync(path.join(dir, n)).isDirectory())
    .sort();
  return names.flatMap((n) =>
    splitSql(fs.readFileSync(path.join(dir, n, "migration.sql"), "utf8")),
  );
}

export function migrationNames(root = process.cwd()): string[] {
  const dir = path.join(root, "prisma", "migrations");
  return fs
    .readdirSync(dir)
    .filter((n) => fs.statSync(path.join(dir, n)).isDirectory())
    .sort();
}

/** Sentencias de un subconjunto de migraciones (en orden). */
export function statementsOf(names: string[], root = process.cwd()): string[] {
  return names.flatMap((n) =>
    splitSql(fs.readFileSync(path.join(root, "prisma", "migrations", n, "migration.sql"), "utf8")),
  );
}
