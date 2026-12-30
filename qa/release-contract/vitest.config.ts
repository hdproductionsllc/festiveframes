import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("../../src", import.meta.url)) } },
  test: {
    environment: "node",
    globals: true,
    include: ["qa/release-contract/*.spec.ts"],
    fileParallelism: false,
    testTimeout: 30000
  },
});