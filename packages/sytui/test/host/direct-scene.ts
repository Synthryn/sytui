import type { ReactElement } from "react";
import { createClassPolicy, type DirectCommit } from "../../src/react/index.ts";
import { createTailwindCompiler } from "../../src/tailwind/compiler.ts";
import { encodeProgramRecord } from "../../src/tailwind/contract.ts";
import { createHarness } from "../react/direct-helpers.ts";

/** Renders React elements through the production direct root with the real Tailwind compiler. */
export async function createDirectScene(): Promise<{
  readonly render: (element: ReactElement) => DirectCommit;
}> {
  const compiler = await createTailwindCompiler();
  const h = createHarness({
    classPolicy: createClassPolicy({ compiler, encode: encodeProgramRecord }),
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
