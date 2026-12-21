import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@mudu/contracts": path.resolve(import.meta.dirname, "packages/contracts/src/index.ts"),
      "@mudu/db": path.resolve(import.meta.dirname, "packages/db/src/index.ts"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts", "packages/**/src/**/*.test.ts", "apps/**/src/**/*.test.ts"],
    testTimeout: 30000,
    hookTimeout: 30000,
    fileParallelism: false,
  },
});
