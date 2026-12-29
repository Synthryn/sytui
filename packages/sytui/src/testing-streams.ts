import { EventEmitter } from "node:events";
import type { SytuiInputStream, SytuiOutputStream } from "./facade-types.ts";
import {
  createVirtualScreen,
  type VirtualCell,
  type VirtualScreen,
  type VirtualScreenSnapshot,
} from "./testing-virtual-screen.ts";

/** A scripted terminal input: `feed` plays bytes the application reads like keystrokes. */
export class TestInputStream extends EventEmitter implements SytuiInputStream {
  readonly isTTY = true;
  isRaw = false;
  columns: number;
  rows: number;

  constructor(columns: number, rows: number) {
    super();
    this.columns = columns;
    this.rows = rows;
  }

  setRawMode(enabled: boolean): this {
    this.isRaw = enabled;
    return this;
  }

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }

  feed(bytes: string): void {
    this.emit("data", bytes);
  }
}

/** A terminal output that swallows frames; the rendered frame is read from the host instead. */
export class TestOutputStream extends EventEmitter implements SytuiOutputStream {
  readonly isTTY = true;
  columns: number;
  rows: number;

  constructor(columns: number, rows: number) {
    super();
    this.columns = columns;
    this.rows = rows;
  }

  /** Everything written, for `screen.cellAt`; dropped on a size change, which repaints it all. */
  #written: unknown[] = [];
  #screen: VirtualScreen | null = null;
  #size = "";

  cellAt(column: number, row: number): VirtualCell {
    const cell = this.snapshot().cells[row]?.[column];
    if (cell === undefined) {
      throw new Error(`screen.cellAt: no cell at column ${String(column)}, row ${String(row)}`);
    }
    return cell;
  }

  /** The cells and cursor the terminal shows now. */
  snapshot(): VirtualScreenSnapshot {
    const size = `${String(this.columns)}x${String(this.rows)}`;
    if (this.#screen === null || size !== this.#size) {
      this.#screen = createVirtualScreen(this.columns, this.rows);
      this.#size = size;
    }
    for (const chunk of this.#written.splice(0)) {
      this.#screen.apply(chunk instanceof Uint8Array ? chunk : Buffer.from(String(chunk)));
    }
    return this.#screen.snapshot();
  }

  write(...arguments_: unknown[]): boolean {
    this.#written.push(arguments_[0]);
    // Split-footer output waits for write callbacks, as a real stream invokes them.
    const callback = arguments_.findLast((argument) => typeof argument === "function");
    if (typeof callback === "function") {
      queueMicrotask(() => {
        Reflect.apply(callback, undefined, []);
      });
    }
    return true;
  }
}
