import { defineConfig } from "vitest/config";
import { loadEnv } from "vite";
import path from "node:path";

// Vitest no lee .env solo: se cargan las variables (TEST_DIRECT_URL, etc.) sin pisar las ya definidas.
for (const [k, v] of Object.entries(loadEnv("test", process.cwd(), ""))) process.env[k] ??= v;

const alias = { "@": path.resolve(__dirname, "src") };

export default defineConfig({
  resolve: { alias },
  test: {
    testTimeout: 30000,
    hookTimeout: 30000,
    pool: "forks",
    // Cada archivo abre su propio pool de conexiones a Neon: se limita el paralelismo.
    maxWorkers: 6,
    globalSetup: ["tests/helpers/global-setup.ts"],
    coverage: {
      provider: "v8",
      include: ["src/domain/**/*.ts"],
      exclude: ["src/domain/types.ts"],
      reporter: ["text-summary", "text"],
      thresholds: { statements: 95, branches: 95, functions: 95, lines: 95 },
    },
    projects: [
      {
        resolve: { alias },
        extends: true,
        test: { name: "unit", environment: "node", include: ["tests/unit/**/*.test.ts"] },
      },
      {
        resolve: { alias },
        extends: true,
        test: {
          name: "integration",
          // Cada consulta viaja a Neon (São Paulo): los tests de series hacen cientos.
          testTimeout: 120000,
          hookTimeout: 120000,
          environment: "node",
          include: ["tests/integration/**/*.test.ts"],
          setupFiles: ["tests/helpers/setup-db.ts"],
        },
      },
    ],
  },
});
