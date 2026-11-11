import { createClassPolicy, type ClassPolicy } from "@sytui/react";
import { createTailwindCompiler } from "../../sytui/src/tailwind/compiler.ts";
import { encodeProgramRecord } from "../../sytui/src/tailwind/contract.ts";

/** The class policy the host builds: the official Tailwind compiler lowered to native programs. */
export async function tailwindClassPolicy(strict = false): Promise<ClassPolicy> {
  const compiler = await createTailwindCompiler();
  return createClassPolicy({ compiler, encode: encodeProgramRecord, strict });
}
