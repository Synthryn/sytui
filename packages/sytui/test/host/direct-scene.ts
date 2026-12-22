import type { ReactElement } from "react";
import { createClassPolicy, type DirectCommit } from "../../src/react/index.ts";
import { createTailwindCompiler } from "../../src/tailwind/compiler.ts";
import { encodeProgramRecord } from "../../src/tailwind/contract.ts";
import { createHarness } from "../react/direct-helpers.ts";

export async function createDirectScene(options: { readonly fitHeight?: boolean } = {}): Promise<{
  readonly render: (element: ReactElement) => DirectCommit;
}> {
  const compiler = await createTailwindCompiler();
  const h = createHarness({
    classPolicy: createClassPolicy({ compiler, encode: encodeProgramRecord }),
    ...options,
  });
  return {
    render: (element) => {
      h.root.render(element);
      const commit = h.take();
      if (commit === null) throw new Error("the render produced no commit");
      if (h.errors.length !== 0)
        throw new Error("the direct root reported an error", { cause: h.errors[0] });
      return commit;
    },
  };
}

interface TargetBinding {
  readonly publicNode: string;
  readonly nativeNode: string;
  readonly generation: string;
}

/**
 * A node no binding names keeps its native id as public id, so tests that pick small public ids move
 * the other native nodes (root, text children) out of the way.
 */
export function withSpareBindings(bindings: readonly TargetBinding[]): readonly TargetBinding[] {
  const taken = new Set(bindings.map((binding) => binding.nativeNode));
  const spare = bindings
    .map((binding) => binding.publicNode)
    .filter((nativeNode) => !taken.has(nativeNode))
    .map((nativeNode) => ({
      publicNode: String(1000 + Number(nativeNode)),
      nativeNode,
      generation: "1",
    }));
  return [...bindings, ...spare];
}
