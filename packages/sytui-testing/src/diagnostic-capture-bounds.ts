const MAX_CAPTURE_WORK = 16 * 1024 * 1024;

export interface CaptureSpan {
  readonly id: string;
  readonly order: number;
  readonly row: number;
  readonly startColumn: number;
  readonly width: number;
  readonly text: string;
  readonly styleId: string;
  readonly semanticOwner: string;
}

export interface CaptureStyle {
  readonly id: string;
  readonly foreground?: string;
  readonly background?: string;
}

export interface CaptureBudget {
  remaining: number;
}

export function createCaptureBudget(): CaptureBudget {
  return { remaining: MAX_CAPTURE_WORK };
}

export function spendCaptureWork(budget: CaptureBudget, units = 1): void {
  if (!Number.isSafeInteger(units) || units < 0 || units > budget.remaining) {
    throw new RangeError("diagnostic capture work is outside its bounded range");
  }
  budget.remaining -= units;
}

export function boundedCaptureString(
  value: unknown,
  maximum: number,
  budget: CaptureBudget,
): string | null {
  if (typeof value !== "string") return null;
  if (value.length > maximum) {
    throw new RangeError("diagnostic capture string is outside its bounded range");
  }
  spendCaptureWork(budget, value.length);
  return value;
}

export function stableCaptureSort<Value extends object>(
  values: readonly Value[],
  compare: (left: Value, right: Value, budget: CaptureBudget) => number,
  budget: CaptureBudget,
): readonly Value[] {
  if (values.length < 2) return values;
  let source: Value[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (value === undefined) throw new RangeError("diagnostic capture record is missing");
    spendCaptureWork(budget);
    source.push(value);
  }
  let target = Array.from<Value>({ length: values.length });
  for (let width = 1; width < source.length; width *= 2) {
    for (let start = 0; start < source.length; start += width * 2) {
      const middle = Math.min(start + width, source.length);
      const end = Math.min(start + width * 2, source.length);
      let left = start;
      let right = middle;
      for (let destination = start; destination < end; destination += 1) {
        spendCaptureWork(budget);
        const leftValue = source[left];
        const rightValue = source[right];
        if (
          left < middle &&
          (right >= end ||
            (leftValue !== undefined &&
              rightValue !== undefined &&
              compare(leftValue, rightValue, budget) <= 0))
        ) {
          if (leftValue === undefined) throw new RangeError("diagnostic capture record is missing");
          target[destination] = leftValue;
          left += 1;
        } else {
          if (rightValue === undefined)
            throw new RangeError("diagnostic capture record is missing");
          target[destination] = rightValue;
          right += 1;
        }
      }
    }
    const swapped = source;
    source = target;
    target = swapped;
  }
  return source;
}

export function compareRanges(
  left: { readonly start: number; readonly end: number },
  right: { readonly start: number; readonly end: number },
  budget: CaptureBudget,
): number {
  spendCaptureWork(budget, 2);
  return left.start - right.start || left.end - right.end;
}

export function compareCaptureSpans(
  left: CaptureSpan,
  right: CaptureSpan,
  budget: CaptureBudget,
): number {
  spendCaptureWork(budget, left.id.length + right.id.length + 2);
  return (
    left.row - right.row ||
    left.startColumn - right.startColumn ||
    compareCaptureStrings(left.id, right.id) ||
    left.order - right.order
  );
}

function compareCaptureStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
