/**
 * What SyTUI does with one class, decided as the running app decides it: the package's Tailwind
 * compiler says whether it is a class at all, and the native declaration checks say whether its
 * declarations can do anything.
 */
import { __unstable__loadDesignSystem } from "tailwindcss";
import { loadNativeBinding } from "../host/native-loader.ts";
import { leadsWithLimitId, limitReason } from "../react/direct/class-limits.ts";
import {
  createTailwindCompiler,
  type TailwindCompiler,
  type TailwindCompilerOptions,
} from "../tailwind/compiler.ts";
import { encodeProgramRecord } from "../tailwind/contract.ts";
import { withComponentTheme } from "../tailwind/default-compiler.ts";
import { tailwindSource } from "../tailwind/source.ts";

export interface ClassVerdict {
  /** `refused`: strict mode throws on it. `inert`: it is accepted and draws nothing different. */
  readonly kind: "refused" | "inert";
  readonly message: string;
}

export type ClassCheck = (classes: readonly string[]) => ReadonlyMap<string, ClassVerdict>;

/** `group` and `peer` (optionally named) are markers: Tailwind emits no CSS for them. */
const MARKER = /^(?:group|peer)(?:\/.+)?$/u;

/** The verdicts of one compiler on `classes`; the classes it takes as they are have none. */
export function judgeClasses(
  compiler: TailwindCompiler,
  classes: readonly string[],
  names: readonly string[],
): ReadonlyMap<string, ClassVerdict> {
  // Absent only from an addon built before the check existed; unknown and unrepresentable classes
  // are still found by the compiler then.
  const validate = loadNativeBinding().validatePrograms;
  const found = new Map<string, ClassVerdict>();
  const { records, unknown, unsupported } = compiler.compileClasses(classes.join(" "));
  for (const token of unknown) {
    if (MARKER.test(token)) continue;
    const near = nearest(token, names);
    const hint = near === undefined ? "" : ` Did you mean "${near}"?`;
    found.set(token, { kind: "refused", message: `"${token}" is not a class.${hint}` });
  }
  for (const { candidate, reason } of unsupported) {
    found.set(candidate, {
      kind: "refused",
      message: `"${candidate}" cannot work in a terminal: ${limitReason(reason)}.`,
    });
  }
  for (const { candidate, code, reason } of validate?.(records.map(encodeProgramRecord)) ?? []) {
    const inert = leadsWithLimitId(code);
    if (inert && found.get(candidate)?.kind === "refused") continue;
    found.set(candidate, {
      kind: inert ? "inert" : "refused",
      message: `"${candidate}" ${inert ? "changes nothing" : "cannot work"}: ${reason}.`,
    });
  }
  return found;
}

export async function createClassCheck(
  options: Pick<TailwindCompilerOptions, "theme" | "customVariants">,
): Promise<ClassCheck> {
  const themed = withComponentTheme(options);
  const compiler = await createTailwindCompiler(themed);
  const system = await __unstable__loadDesignSystem(tailwindSource(themed).source, { base: "/" });
  const names = system.getClassList().map(([name]) => name);
  const seen = new Map<string, ClassVerdict | null>();

  return (classes) => {
    const fresh = [...new Set(classes.filter((token) => !seen.has(token)))];
    if (fresh.length > 0) {
      const verdicts = judgeClasses(compiler, fresh, names);
      for (const token of fresh) seen.set(token, verdicts.get(token) ?? null);
    }
    const found = new Map<string, ClassVerdict>();
    for (const token of classes) {
      const verdict = seen.get(token);
      if (verdict !== undefined && verdict !== null) found.set(token, verdict);
    }
    return found;
  };
}

/** The class closest to a misspelt one, under the same variants; `undefined` when none is close. */
function nearest(token: string, names: readonly string[]): string | undefined {
  const cut = token.lastIndexOf(":") + 1;
  const utility = token.slice(cut);
  let best: string | undefined;
  let distance = Math.max(1, Math.min(3, Math.floor(utility.length / 4))) + 1;
  for (const name of names) {
    if (Math.abs(name.length - utility.length) >= distance) continue;
    const next = editDistance(utility, name);
    if (next < distance) {
      best = name;
      distance = next;
    }
  }
  return best === undefined ? undefined : `${token.slice(0, cut)}${best}`;
}

function editDistance(left: string, right: string): number {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= right.length; column += 1) {
      const swap = left[row - 1] === right[column - 1] ? 0 : 1;
      current.push(
        Math.min(
          (previous[column] ?? 0) + 1,
          (current[column - 1] ?? 0) + 1,
          (previous[column - 1] ?? 0) + swap,
        ),
      );
    }
    previous = current;
  }
  return previous[right.length] ?? 0;
}
