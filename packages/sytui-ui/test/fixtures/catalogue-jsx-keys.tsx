import { Button, Tabs, Text } from "../../dist/index.js";
import type { UIElement } from "@sytui/jsx";

const buttonProps = { label: "Open", commandId: "open" } as const;
const readonlyTextProps = Object.freeze({ text: "ready", tone: "accent" } as const);

export const stringKeyBeforeSpread: UIElement = <Button key="button" {...buttonProps} />;
export const numberKeyBeforeSpread: UIElement = <Text key={0} text="zero" />;
export const bigintKeyAfterSpread: UIElement = <Text {...readonlyTextProps} key={7n} />;
export const readonlySpreadWithStringKey: UIElement = <Text key="text" {...readonlyTextProps} />;
export const emptyText: UIElement = <Text />;

// @ts-expect-error JSX keys still accept only the declared key primitives.
const invalidBooleanKey = <Button key={true} {...buttonProps} />;

// @ts-expect-error Ordinary component props retain their declared value types.
const invalidLabel = <Button label={false} />;

// @ts-expect-error Tabs requires its item collection.
const missingTabsItems = <Tabs />;

// @ts-expect-error Catalogue props remain exact on JSX literals.
const unknownLiteral = <Text text="ready" texxt="typo" />;

const unknownVariableProps = { text: "ready", texxt: "typo" } as const;
// @ts-expect-error Catalogue props remain exact on variable spreads.
const unknownVariableSpread = <Text {...unknownVariableProps} />;

export const inferredLiteralProps = <Text {...readonlyTextProps} tone="accent" />;

void [invalidBooleanKey, invalidLabel, missingTabsItems, unknownLiteral, unknownVariableSpread];
