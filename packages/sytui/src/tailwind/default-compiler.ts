import { createTailwindCompiler } from "./compiler.ts";

/**
 * The default-theme compiler, built once at module load so an application without its own
 * `@theme` renders its first frame synchronously. Applications with a theme build their own in `start()`.
 */
export const defaultTailwindCompiler = await createTailwindCompiler();
