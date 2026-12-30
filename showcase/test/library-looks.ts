import { fileURLToPath } from "node:url";
import {
  API,
  SignatureKind,
  SymbolFlags,
  type Project,
  type Symbol as TsSymbol,
} from "typescript/unstable/sync";

/** A prop, or a render flag, that changes how a component looks. */
export interface Look {
  readonly name: string;
  /** `flag`: hover, press or keyboard focus, which the component reports and no prop sets. */
  readonly kind: "prop" | "flag";
  /** The members of a string union; empty for anything else. */
  readonly values: readonly string[];
}

const LOOK_PROP =
  /^(size|variant|tone|mode|side|placement|orientation|collapsible|selectionMode|align|withHandle|is[A-Z]\w*)$/u;
const HELD_FLAGS = ["isHovered", "isPressed", "isFocusVisible"];

const root = fileURLToPath(new URL("..", import.meta.url));
const config = `${root}tsconfig.json`;

function valuesOf(project: Project, symbol: TsSymbol): string[] {
  const type = project.checker.getTypeOfSymbol(symbol);
  const members = type === undefined ? [] : type.isUnionType() ? type.getTypes() : [type];
  return members.flatMap((member) =>
    "value" in member && typeof member.value === "string" ? [member.value] : [],
  );
}

/** The flags a `className` function is handed: what the component can look like on its own. */
function flagsOf(project: Project, className: TsSymbol): Look[] {
  const type = project.checker.getTypeOfSymbol(className);
  const members = type === undefined ? [] : type.isUnionType() ? type.getTypes() : [type];
  return members.flatMap((member) => {
    const signature = project.checker.getSignaturesOfType(member, SignatureKind.Call)[0];
    if (signature === undefined) return [];
    const values = project.checker.getParameterType(signature, 0);
    if (values === undefined) return [];
    return project.checker
      .getPropertiesOfType(values)
      .filter(
        ({ name, flags }) => HELD_FLAGS.includes(name) && (flags & SymbolFlags.Optional) === 0,
      )
      .map(({ name }) => ({ name, kind: "flag" as const, values: [] }));
  });
}

/** The looks of every component the library exports, read from its own prop types. */
export function libraryLooks(): ReadonlyMap<string, readonly Look[]> {
  const api = new API({ cwd: root });
  try {
    const project = api.updateSnapshot({ openProjects: [config] }).getProject(config);
    const file = project?.program.getSourceFile(`${root}src/index.tsx`);
    const library = project?.program.getSourceFile(`${root}../packages/sytui/src/index.ts`);
    if (project === undefined || file === undefined || library === undefined)
      throw new Error("The showcase project does not load");
    const module = project.checker.getSymbolAtLocation(library);
    if (module === undefined) throw new Error("The library has no module symbol");
    const looks = new Map<string, readonly Look[]>();
    for (const symbol of project.checker.getExportsOfModule(module)) {
      if (!/^[A-Z][a-z]/u.test(symbol.name)) continue;
      const type = project.checker.getTypeOfSymbolAtLocation(symbol, file);
      const signature = project.checker.getSignaturesOfType(type, SignatureKind.Call)[0];
      if (signature === undefined) continue;
      const props = project.checker.getParameterType(signature, 0);
      if (props === undefined) continue;
      const found = project.checker.getPropertiesOfType(props).flatMap((property): Look[] => {
        if (property.name === "className") return flagsOf(project, property);
        if (!LOOK_PROP.test(property.name)) return [];
        return [{ name: property.name, kind: "prop", values: valuesOf(project, property) }];
      });
      looks.set(symbol.name, found);
    }
    return looks;
  } finally {
    api.close();
  }
}
