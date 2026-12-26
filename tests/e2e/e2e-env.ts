import fs from "node:fs";

/** Schema de la rama `test` de Neon que usan los e2e. */
export const E2E_SCHEMA = "e2e";

/** Carga .env (no pisa lo que ya esté definido) para tener TEST_DIRECT_URL en el proceso de Playwright. */
export function loadDotEnv(): void {
  if (fs.existsSync(".env")) process.loadEnvFile(".env");
}
