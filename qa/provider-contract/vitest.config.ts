import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
export default defineConfig({
  cacheDir: fileURLToPath(new URL("./.vite-cache", import.meta.url)),
  resolve:{alias:{"@":fileURLToPath(new URL("../../src",import.meta.url))}},
  test:{environment:"node",include:["qa/provider-contract/checkout-pause-race.spec.ts","src/app/api/checkout/route.test.ts"],fileParallelism:false,testTimeout:10000}
});