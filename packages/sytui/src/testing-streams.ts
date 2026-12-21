import { EventEmitter } from "node:events";
import type { SytuiInputStream, SytuiOutputStream } from "./facade-types.ts";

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

  write(...arguments_: unknown[]): boolean {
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
