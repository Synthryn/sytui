export class Model {
  constructor(columns: number, rows: number);
  feed(bytes: Buffer): Promise<void>;
  resize(columns: number, rows: number): void;
}
/** The first differences between what the two terminals show; empty when they agree. */
export function compare(left: Model, right: Model): unknown[];
