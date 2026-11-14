import { useState, type ReactElement, type ReactNode } from "react";
import { Button, Heading, Keyboard, Text, type ComponentDoc, type SytuiClipboard } from "sytui";
import { highlightLine, type CodeToken } from "./highlight.ts";
import { ICON } from "./icons.ts";

export type Clipboard = Pick<SytuiClipboard, "write">;

// `role` is accepted by the direct host but missing from the intrinsic element types.
export const ROLE = {
  region: { role: "region" },
  status: { role: "status" },
  document: { role: "document" },
};

const PROSE = "whitespace-normal text-muted-foreground";

export function Section({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <view className="flex flex-col" aria-label={title} {...ROLE.region}>
      <Heading level={2} className="text-foreground font-bold">
        {title}
      </Heading>
      {children}
    </view>
  );
}

/** A raised frame around an example or a block of code. */
const FRAME = "flex flex-col bg-background rounded-xl px-3 py-1";

const CODE_COLOR: Readonly<Record<CodeToken["kind"], string>> = {
  plain: "text-foreground",
  keyword: "text-pink-700 dark:text-pink-400",
  string: "text-emerald-700 dark:text-emerald-400",
  tag: "text-orange-700 dark:text-orange-400",
  number: "text-sky-700 dark:text-sky-400",
  comment: "text-muted-foreground",
};

/** Source with colours, one row per line; leading spaces are kept so the indentation reads. */
function Code({ source }: { source: string }): ReactElement {
  return (
    <view className="flex flex-col flex-1 min-w-0 overflow-hidden">
      {source.split("\n").map((line, row) => (
        <view key={row} className="flex flex-row">
          {line === "" ? (
            <text> </text>
          ) : (
            highlightLine(line).map((token, column) => (
              <text key={column} className={`whitespace-pre ${CODE_COLOR[token.kind]}`}>
                {token.text}
              </text>
            ))
          )}
        </view>
      ))}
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
    <view className="flex flex-col 2xl:flex 2xl:flex-row 2xl:gap-2 mb-1">
      <view className="flex flex-row gap-1 2xl:w-[48ch] 2xl:shrink-0">
        <text className="font-bold text-foreground">{props.name}</text>
        {props.type === undefined ? null : (
          <text className="text-muted-foreground whitespace-normal flex-1">{props.type}</text>
        )}
        {props.extra === undefined ? null : (
          <text className="text-ring whitespace-normal max-w-[22ch]">{props.extra}</text>
        )}
      </view>
      <text className={`${PROSE} 2xl:flex-1`}>{props.description}</text>
    </view>
  );
}

/** Centres an example with room around it; the example is at least 40 columns wide. */
function Stage({ children }: { children: ReactNode }): ReactElement {
  return (
    <view className="flex flex-col items-center py-1">
      <view className="flex flex-col min-w-[40ch] max-w-full">{children}</view>
    </view>
  );
}

function Demos({ doc }: { doc: ComponentDoc }): ReactElement {
  return (
    <>
      {(doc.variants ?? []).map(({ title, Demo }) => (
        <Section key={title} title={title}>
          <view className={FRAME}>
            <Stage>
              <Demo />
            </Stage>
          </view>
        </Section>
      ))}
    </>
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
      return undefined;
    });
  };
  return (
    <view className={`${FRAME} gap-1`} aria-label="Example" {...ROLE.region}>
      <Stage>
        <doc.Demo />
      </Stage>
      <view className="flex flex-row gap-2 bg-card rounded-lg px-2 py-1">
        <Code source={doc.source} />
        <view className="flex flex-col items-end shrink-0">
          <Button size="sm" variant="quiet" onPress={copy} aria-label="Copy source">
            {status.startsWith("Copied") ? `${ICON.check} Copied` : `${ICON.copy} Copy`}
          </Button>
        </view>
      </view>
      {status === "" ? null : (
        <text {...ROLE.status} className="text-muted-foreground">
          {status}
        </text>
      )}
    </view>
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
    <view
      className="flex flex-col gap-1 w-full max-w-[112ch]"
      {...ROLE.document}
      aria-label={doc.name}
    >
      <view className="flex flex-col">
        <Heading level={1} className="text-foreground font-bold text-3xl">
          {doc.name}
        </Heading>
        <Text className={PROSE}>{doc.description}</Text>
      </view>
      <SourceBlock key={doc.slug} doc={doc} clipboard={clipboard} />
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
    </view>
  );
}
