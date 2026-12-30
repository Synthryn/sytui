import type { PseudoTerminalModule } from "../../src/testing-pixels.ts";

export function ptySupport(
  canonicalNode: boolean,
): Promise<Readonly<{ nodePty: PseudoTerminalModule | null; skip: string | false }>>;
