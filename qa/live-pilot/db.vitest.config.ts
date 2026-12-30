import {defineConfig} from "vitest/config";
import {fileURLToPath} from "node:url";
export default defineConfig({resolve:{alias:{"@":fileURLToPath(new URL("../../src",import.meta.url))}},test:{environment:"node",include:["qa/live-pilot/db.fixture.ts"],fileParallelism:false,testTimeout:30000},cacheDir:"qa/live-pilot/.vite-cache"});
