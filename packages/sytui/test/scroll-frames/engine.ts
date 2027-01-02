// The modules a page is driven with. The comparison with another build takes them from there.
import { createAppServices } from "../../src/app-services.ts";
import { createPageSource } from "../../src/console/page.ts";
import { TextSelectionController } from "../../src/controllers/index.ts";
import { createDirectAppAssembly } from "../../src/direct-app-assembly.ts";
import { createSourceApp } from "../../src/host-app.ts";
import { InlineBridge } from "../../src/inline-bridge.ts";
import { observedHeadlessNativeSession } from "../../src/native-public-bridge.ts";
import { resolveProfile } from "../../src/profile/index.ts";
import { settle } from "../../src/settled.ts";
import { TestInputStream, TestOutputStream } from "../../src/testing-streams.ts";

export const ENGINE = {
  createAppServices,
  createDirectAppAssembly,
  createPageSource,
  createSourceApp,
  InlineBridge,
  observedHeadlessNativeSession,
  resolveProfile,
  settle,
  TestInputStream,
  TestOutputStream,
  TextSelectionController,
};

export type Engine = typeof ENGINE;
