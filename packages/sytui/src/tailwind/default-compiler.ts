import { componentThemeCss } from "../components/shared/tokens.ts";
import {
  createTailwindCompiler,
  type TailwindCompiler,
  type TailwindCompilerOptions,
} from "./compiler.ts";

// The default theme compiler is immutable and the same for every app.
let defaultCompiler: Promise<TailwindCompiler> | undefined;

/**
 * `options` with the component tokens declared first, so the default `className` of every
 * component resolves without configuration. The application's own `@theme` comes after and wins.
 */
export function withComponentTheme(options: TailwindCompilerOptions = {}): TailwindCompilerOptions {
  const tokens = componentThemeCss();
  return {
    ...options,
    theme: options.theme === undefined ? tokens : `${tokens}\n${options.theme}`,
  };
}

/**
 * The default-theme compiler, shared by every application without its own `@theme`. It is built
 * on first use rather than at import so loading the package stays cheap (D-16).
 */
export function defaultTailwindCompiler(): Promise<TailwindCompiler> {
  defaultCompiler ??= createTailwindCompiler(withComponentTheme());
  return defaultCompiler;
}
