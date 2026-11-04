export const MAX_CHILDREN = 65_536;
export const MAX_PROPS = 256;
export const MAX_PROP_DEPTH = 32;
export class UIInputError extends Error {
  readonly code = "sytui-jsx-invalid-input" as const;

  constructor(message: string) {
    super(message);
    this.name = "UIInputError";
  }
}
