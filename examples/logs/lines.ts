// The log viewer's data, apart from its components so that a save of the app keeps its state.
type Level = "info" | "warn" | "error";
export interface LogLine {
  readonly id: number;
  readonly level: Level;
  readonly text: string;
}

const EVENTS = [
  "GET /api/items 200",
  "cache miss for key user:42",
  "retry 2 of 5 after timeout",
  "connection reset by peer",
];

/** Deterministic sample data: no clock and no random numbers, so every run draws the same rows. */
export function sampleLines(count: number): LogLine[] {
  return Array.from({ length: count }, (_, id) => ({
    id,
    level: id % 17 === 0 ? "error" : id % 5 === 0 ? "warn" : "info",
    text: `${EVENTS[id % EVENTS.length] ?? ""} #${String(id)}`,
  }));
}
