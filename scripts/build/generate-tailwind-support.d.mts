export interface SupportRow {
  readonly category: string;
  readonly className: string;
  readonly cell: string;
  readonly kitty: string;
  readonly cause: string;
  readonly note: string;
}

export function supportRows(
  rows: readonly {
    readonly category: string;
    readonly className: string;
    readonly exclusion: string | null;
    readonly kittyExclusion: string | null;
  }[],
  cellVerdicts: Readonly<Record<string, string>>,
  kittyVerdicts: Readonly<Record<string, string>>,
): SupportRow[];

export function renderSupport(rows: readonly SupportRow[]): string;

export function causeOf(
  className: string,
  route: "cell" | "kitty",
  state: string,
  note: string,
): string;
