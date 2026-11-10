import { useState, type ReactElement, type ReactNode } from "react";
import { Button, Heading, Keyboard, Separator, Text, type ComponentDoc } from "sytui";
import type { SytuiClipboard } from "@sytui/react";

export type Clipboard = Pick<SytuiClipboard, "write">;

// `role` is accepted by the direct host but missing from the intrinsic element types.
const ROLE = {
  region: { role: "region" },
  status: { role: "status" },
  document: { role: "document" },
};

const PROSE = "whitespace-normal text-muted-foreground";

function Section({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <view className="flex-col" aria-label={title} {...ROLE.region}>
      <Heading level={2} className="text-primary font-bold">
        {title}
      </Heading>
      <Separator className="text-border" />
      {children}
    </view>
  );
}

/** Name, type and description in one row from 96 columns, stacked below. */
function Entry(props: {
  name: string;
  type?: string;
  extra?: string;
  description: string;
}): ReactElement {
  return (
    <view className="flex-col 2xl:flex 2xl:flex-row 2xl:gap-2 mb-1">
      <view className="flex flex-row gap-1 2xl:w-[48ch] 2xl:shrink-0">
        <text className="font-bold text-foreground">{props.name}</text>
        {props.type === undefined ? null : (
          <text className="text-muted-foreground whitespace-normal flex-1">{props.type}</text>
        )}
        {props.extra === undefined ? null : <text className="text-primary">{props.extra}</text>}
      </view>
      <text className={`${PROSE} 2xl:flex-1`}>{props.description}</text>
    </view>
  );
}

function Demos({ doc }: { doc: ComponentDoc }): ReactElement {
  const demos = [{ title: "Default", Demo: doc.Demo }, ...(doc.variants ?? [])];
  return (
    <Section title="Examples">
      {demos.map(({ title, Demo }) => (
        <view key={title} className="flex-col mb-1">
          <text className="text-muted-foreground">{title}</text>
          <view className="border border-border p-1 flex-col">
            <Demo />
          </view>
        </view>
      ))}
    </Section>
  );
}

function SourceBlock({
  doc,
  clipboard,
}: {
  doc: ComponentDoc;
  clipboard?: Clipboard;
}): ReactElement {
  const [status, setStatus] = useState("");
  const copy = (): void => {
    if (clipboard === undefined) {
      setStatus("Copy needs a terminal with clipboard access");
      return;
    }
    void clipboard.write(doc.source).then((receipt) => {
      setStatus(
        receipt.ok
          ? `Copied ${String(doc.source.length)} characters (OSC 52, ${receipt.acceptance})`
          : `Copy failed: ${receipt.message}`,
      );
    });
  };
  return (
    <Section title="Source">
      <view className="flex flex-row gap-2 mb-1">
        <Button
          onPress={copy}
          className="px-2 bg-primary text-primary-foreground data-[focus-visible]:underline data-[hovered]:bg-primary/80"
        >
          Copy source
        </Button>
        <text {...ROLE.status} className="text-muted-foreground">
          {status}
        </text>
      </view>
      <view className="flex-col bg-muted px-2">
        {doc.source.split("\n").map((line, index) => (
          <text key={index} className="whitespace-pre text-foreground">
            {line === "" ? " " : line}
          </text>
        ))}
      </view>
    </Section>
  );
}

function List({ items, empty }: { items: readonly ReactNode[]; empty: string }): ReactElement {
  return items.length === 0 ? <text className="text-muted-foreground">{empty}</text> : <>{items}</>;
}

/** The documentation page of one component. */
export function DocPage({
  doc,
  clipboard,
}: {
  doc: ComponentDoc;
  clipboard?: Clipboard;
}): ReactElement {
  return (
    <view className="flex-col gap-1" {...ROLE.document} aria-label={doc.name}>
      <view className="flex-col">
        <Heading level={1} className="text-foreground font-bold">
          {doc.name}
        </Heading>
        <Text className={PROSE}>{doc.description}</Text>
      </view>
      <Demos doc={doc} />
      <Section title="Props">
        <List
          empty="No props."
          items={doc.props.map((prop) => (
            <Entry
              key={prop.name}
              name={prop.name}
              type={prop.type}
              extra={prop.default === undefined ? undefined : `= ${prop.default}`}
              description={prop.description}
            />
          ))}
        />
      </Section>
      <Section title="Keyboard">
        <List
          empty="No keyboard interaction."
          items={doc.keys.map((entry) => (
            <view key={entry.key} className="flex flex-row gap-2">
              <Keyboard>{entry.key}</Keyboard>
              <text className={`${PROSE} flex-1`}>{entry.action}</text>
            </view>
          ))}
        />
      </Section>
      <Section title="Accessibility">
        <Entry name="role" type={doc.a11y.role} description={`Name: ${doc.a11y.name}`} />
        {doc.a11y.states.length === 0 ? null : (
          <Entry name="states" type={doc.a11y.states.join(", ")} description="Published states." />
        )}
        <List
          empty=""
          items={doc.a11y.notes.map((note) => (
            <text key={note} className={PROSE}>
              {`- ${note}`}
            </text>
          ))}
        />
      </Section>
      <Section title="Render props">
        <List
          empty="No render props."
          items={doc.renderProps.map((value) => (
            <Entry
              key={value.name}
              name={value.name}
              type={value.type}
              description={value.description}
            />
          ))}
        />
      </Section>
      <Section title="Data attributes">
        <List
          empty="No data attributes."
          items={doc.dataAttributes.map((value) => (
            <Entry key={value.name} name={value.name} description={value.description} />
          ))}
        />
      </Section>
      <SourceBlock key={doc.slug} doc={doc} clipboard={clipboard} />
    </view>
  );
}
