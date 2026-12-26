import { defineConfig, devices } from "@playwright/test";
import { E2E_SCHEMA, loadDotEnv } from "./tests/e2e/e2e-env";
import { schemaUrl } from "./tests/helpers/test-db";

const PORT = 3100;
loadDotEnv();
const dbUrl = schemaUrl(E2E_SCHEMA, 5);

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] }, grepInvert: /@mobile/ },
    { name: "mobile", use: { ...devices["Pixel 7"] }, grep: /@mobile/ },
  ],
  webServer: {
    // Compila, crea un schema limpio en la rama `test` de Neon y levanta el servidor de producción en un puerto propio.
    command: `npm run build && npx tsx tests/e2e/prepare-db.ts && npx next start -p ${PORT}`,
    url: `http://localhost:${PORT}/login`,
    timeout: 300_000,
    reuseExistingServer: false,
    env: {
      DATABASE_URL: dbUrl,
      DIRECT_URL: dbUrl,
      SESSION_SECRET: "e2e-secret-e2e-secret-e2e-secret-123456",
      NODE_ENV: "production",
    },
  },
});
