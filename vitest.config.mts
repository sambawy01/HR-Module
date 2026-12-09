import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// unit: pure logic, nothing installed. db: needs DATABASE_URL (skipped without it).
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    projects: [
      { extends: true, test: { name: "unit", include: ["tests/unit/**/*.test.ts"] } },
      { extends: true, test: { name: "db", include: ["tests/db/**/*.test.ts"], fileParallelism: false, testTimeout: 30000 } },
    ],
  },
});
