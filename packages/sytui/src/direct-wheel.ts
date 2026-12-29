import type { InputInteractionReceipt } from "./host/index.ts";
import type { DirectInput } from "./direct-input.ts";
import type { NativePointer } from "./direct-event-records.ts";
import { isDisabled, propFunction } from "./direct-interaction-props.ts";
import type { DirectScroll } from "./direct-scroll.ts";
import {
  instanceOfHandle,
  publicInstanceOf,
  type DirectHandle,
  type DirectInstance,
  type DirectWheelEvent,
} from "./react/index.ts";

export interface DirectWheelOptions {
  readonly scroll: DirectScroll;
  readonly input: Pick<DirectInput, "wheel">;
  /** The element at or above `node` with a handler for one of `names`. */
  readonly receiver: (node: bigint, names: readonly string[]) => DirectInstance | null;
  readonly batch: (run: () => void) => void;
}

/** Where wheel reports go: a keymap command, an `onWheel` handler, a multiline input, else a scroll container. */
export class DirectWheel {
  /** The last routed report, while a command claimed it. */
  #claimed: NativePointer | null = null;
  readonly #options: DirectWheelOptions;

  constructor(options: DirectWheelOptions) {
    this.#options = options;
  }

  /** An unclaimed wheel scrolls what is under it; a refused report keeps the last claim there. */
  route(report: NativePointer, receipt: InputInteractionReceipt | null): void {
    if (receipt !== null) this.#claimed = (receipt.command ?? null) === null ? null : report;
    const claimed = this.#claimed;
    // Shift turns a vertical wheel sideways, as in a browser.
    const sideways = report.deltaColumn === 0 && report.modifiers.includes("shift");
    const deltaRow = sideways ? 0 : report.deltaRow;
    const deltaColumn = sideways ? report.deltaRow : report.deltaColumn;
    if (
      report.target === null ||
      (deltaRow === 0 && deltaColumn === 0) ||
      (claimed !== null && claimed.column === report.column && claimed.row === report.row)
    ) {
      return;
    }
    const { scroll, input, batch } = this.#options;
    const move = (node: bigint): void => {
      if (deltaRow !== 0) scroll.wheel(node, deltaRow, report.at);
      if (deltaColumn !== 0) scroll.wheel(node, deltaColumn, report.at, "x");
    };
    const receiver = this.#options.receiver(report.target, ["onWheel"]);
    const handler = receiver === null ? null : propFunction(receiver, "onWheel");
    if (receiver !== null && handler !== null) {
      const event: DirectWheelEvent = Object.freeze({
        type: "wheel",
        deltaRow,
        deltaColumn,
        timeStamp: report.at ?? performance.now(),
        modifiers: report.modifiers,
        target: publicInstanceOf(receiver),
        scroll: (scroller: DirectHandle): void => {
          const instance = instanceOfHandle(scroller);
          if (instance !== undefined) move(instance.handle.node);
        },
      });
      if (!isDisabled(receiver)) batch(() => handler(event));
      return;
    }
    if (deltaRow === 0 || !input.wheel(report.target, deltaRow)) move(report.target);
  }
}
