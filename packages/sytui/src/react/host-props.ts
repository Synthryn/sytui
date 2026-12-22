export const MAX_CHILDREN = 65_536;
export const MAX_DEPTH = 48;
export const MAX_PROPS = 256;
export const MAX_STRING_LENGTH = 1_048_576;

export class ReactHostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReactHostError";
  }
}

export function validateText(value: string): void {
  if (value.length > MAX_STRING_LENGTH) throw new ReactHostError("text exceeds the adapter limit");
}
