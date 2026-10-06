import { writeFileSync } from "node:fs";
import { join } from "node:path";

export function writeConsumerJsxVerification(directory) {
  writeFileSync(
    join(directory, "verify-jsx.tsx"),
    `
import type { UIElement } from "sytui";
import { Text } from "sytui/ui";

function Card(props: Readonly<{ label: string; children: UIElement }>): UIElement {
  return <view label={props.label}>{props.children}</view>;
}
function Box(props: Readonly<{ label: string }>): UIElement {
  return <view label={props.label} />;
}

const spread = { label: "spread" };
export const tree = <>
  <Card label="component" key="component"><Text text="child" /></Card>
  <Box key="before" {...spread} />
  <Text key={0} {...{ text: "zero" }} />
  <Text key={7n} text="bigint" />
</>;
`,
  );
  for (const jsx of ["react-jsx", "react-jsxdev"]) {
    writeFileSync(
      join(directory, `tsconfig.${jsx}.json`),
      `${JSON.stringify(
        {
          compilerOptions: {
            exactOptionalPropertyTypes: true,
            module: "NodeNext",
            moduleResolution: "NodeNext",
            noEmitOnError: true,
            noUncheckedIndexedAccess: true,
            strict: true,
            target: "ES2024",
            types: [],
            jsx,
            jsxImportSource: "sytui",
            outDir: jsx,
          },
          include: ["verify-jsx.tsx"],
        },
        null,
        2,
      )}\n`,
    );
  }
  writeFileSync(
    join(directory, "verify-jsx.mjs"),
    `
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const nodeModulesRoot = realpathSync(join(import.meta.dirname, "node_modules"));
for (const specifier of ["sytui", "sytui/ui", "sytui/jsx-runtime", "sytui/jsx-dev-runtime"]) {
  const resolved = realpathSync(fileURLToPath(import.meta.resolve(specifier)));
  assert.ok(resolved.startsWith(nodeModulesRoot + sep), "workspace resolution for " + specifier);
}
let production;
for (const mode of ["react-jsx", "react-jsxdev"]) {
  const { tree } = await import("./" + mode + "/verify-jsx.js");
  assert.equal(tree.kind, "fragment");
  assert.equal(tree.key, null);
  assert.equal(tree.children.length, 4);
  assert.deepEqual(tree.children.map((child) => child.key), ["component", "before", "0", "7"]);
  assert.equal(tree.children[0].kind, "view");
  assert.equal(tree.children[0].props.label, "component");
  assert.equal(tree.children[0].children[0].props.text, "child");
  assert.equal(tree.children[1].props.label, "spread");
  assert.equal(tree.children[2].props.text, "zero");
  assert.equal(tree.children[3].props.text, "bigint");
  assert.equal(Object.isFrozen(tree), true);
  assert.equal(Object.isFrozen(tree.children), true);
  for (const child of tree.children) {
    assert.equal(Object.hasOwn(child.props, "key"), false);
    assert.equal(Object.isFrozen(child), true);
  }
  if (mode === "react-jsx") production = tree;
  else assert.deepEqual(tree, production);
}
`,
  );
}
