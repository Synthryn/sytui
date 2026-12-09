/** Terminal output preferences selected from validated platform evidence. */
export type PlatformEncoderColorDepth = "monochrome" | "ansi16" | "ansi256" | "truecolor";

export type EncoderProfile =
  | Readonly<{ readonly kind: "plain" }>
  | Readonly<{
      readonly kind: "ansi";
      readonly colorDepth?: Exclude<PlatformEncoderColorDepth, "monochrome">;
      readonly noColor?: boolean;
      readonly osc8?: boolean;
      readonly textSizing?: boolean;
    }>
  | Readonly<{
      readonly kind: "terminfo";
      readonly name: string;
      readonly colorDepth?: Exclude<PlatformEncoderColorDepth, "monochrome">;
      readonly noColor?: boolean;
      readonly osc8?: boolean;
      readonly textSizing?: boolean;
    }>;

/** Encoder metadata selected from validated platform evidence. */
export type PlatformEncoderProfile = EncoderProfile & Readonly<{ readonly noColor?: boolean }>;
