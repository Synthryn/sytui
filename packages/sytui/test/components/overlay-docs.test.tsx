import { afterEach, describe, expect, it } from "vitest";
import dialogDoc from "../../src/components/dialog/dialog.doc.ts";
import modalDoc from "../../src/components/modal/modal.doc.ts";
import modalOverlayDoc from "../../src/components/modal/modal-overlay.doc.ts";
import dialogTriggerDoc from "../../src/components/popover/dialog-trigger.doc.ts";
import sheetDoc from "../../src/components/sheet/sheet.doc.ts";
import toastDoc from "../../src/components/toast/toast.doc.ts";
import toastRegionDoc from "../../src/components/toast/toast-region.doc.ts";
import tooltipDoc from "../../src/components/tooltip/tooltip.doc.ts";
import tooltipTriggerDoc from "../../src/components/tooltip/tooltip-trigger.doc.ts";
import type { ComponentDoc } from "../../src/components/shared/doc.ts";
import { checkDoc, DOC_TIMEOUT } from "./check-doc.ts";
import { unmountAll } from "./support.ts";

const CASES: readonly (readonly [ComponentDoc, string])[] = [
  [dialogDoc, "dialog/dialog"],
  [modalDoc, "modal/modal"],
  [modalOverlayDoc, "modal/modal-overlay"],
  [dialogTriggerDoc, "popover/dialog-trigger"],
  [sheetDoc, "sheet/sheet"],
  [toastDoc, "toast/toast"],
  [toastRegionDoc, "toast/toast-region"],
  [tooltipDoc, "tooltip/tooltip"],
  [tooltipTriggerDoc, "tooltip/tooltip-trigger"],
];

describe("overlay doc modules", () => {
  afterEach(unmountAll);
  it.each(CASES)(
    "%s matches its files",
    async (doc, path) => {
      const file = new URL(`../../src/components/${path}.doc.ts`, import.meta.url).pathname;
      await checkDoc(doc, file);
      expect(doc.name).not.toBe("");
    },
    DOC_TIMEOUT,
  );
});
