export type ProvenanceRecord = Readonly<Record<string, unknown>>;

export type ProvenanceFailure = (message: string, path: string) => Error;
