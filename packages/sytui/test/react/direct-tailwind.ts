import { createClassPolicy, type ClassPolicy } from "../../src/react/index.ts";
import { createTailwindCompiler } from "../../src/tailwind/compiler.ts";
import { encodeProgramRecord } from "../../src/tailwind/contract.ts";

export async function tailwindClassPolicy(): Promise<ClassPolicy> {
  const compiler = await createTailwindCompiler();
  return createClassPolicy({ compiler, encode: encodeProgramRecord });
}
