import { createTailwindCompiler, type TailwindCompiler } from "./compiler.ts";

let defaultCompiler: Promise<TailwindCompiler> | undefined;

/**
 * The default-theme compiler, shared by every application without its own `@theme`. It is built
 * on first use rather than at import so loading the package stays cheap (D-16).
 */
export function defaultTailwindCompiler(): Promise<TailwindCompiler> {
  defaultCompiler ??= createTailwindCompiler();
  return defaultCompiler;
}
