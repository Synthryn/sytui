import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { sytuiVitestTestDefaults } from "../sytui-vitest.ts";

export default defineConfig({
  test: {
    ...sytuiVitestTestDefaults(),
    fileParallelism: false,
    maxWorkers: 1,
    setupFiles: [fileURLToPath(new URL("./test/private-runtime-setup.ts", import.meta.url))],
  },
  resolve: {
    alias: [
      {
        find: /^@sytui\/host-node\/_private\/native-retirement$/u,
        replacement: fileURLToPath(
          new URL("../sytui-host-node/src/native-retirement-private.ts", import.meta.url),
        ),
      },
      {
        find: /^@sytui\/host-node\/_private\/native-cleanup-journal$/u,
        replacement: fileURLToPath(
          new URL("../sytui-host-node/src/native-cleanup-journal-private.ts", import.meta.url),
        ),
      },
    ],
  },
});
