import type { ReactElement, ReactNode } from "react";
import { Card, Column, Row, Text } from "@sytui/react";
import { cx } from "sytui/ui";

/** Content width from which demo cards sit side by side. */
export const WIDE_COLUMNS = 96;

interface PageProps {
  readonly title: string;
  readonly description: string;
  readonly children: ReactNode;
}

/** A docs-style page: a heading, one muted sentence, then the demos. */
export function Page({ title, description, children }: PageProps): ReactElement {
  return (
    <Column label={title} className="col gap-1 p-1 grow">
      <Text text={title} size="xl" weight="bold" className="fg-heading" />
      <Text text={description} className="fg-muted" />
      {children}
    </Column>
  );
}

interface DemoProps {
  readonly title: string;
  readonly description?: string;
  readonly children: ReactNode;
  readonly className?: string;
  /** Drops the vertical padding and gaps so a tall page still fits a short terminal. */
  readonly dense?: boolean;
}

/** One bordered preview card: title, optional hint and the live component. */
export function Demo({ title, description, children, className, dense }: DemoProps): ReactElement {
  return (
    <Card
      label={title}
      radius="lg"
      elevation="none"
      className={cx(
        "col gap-0 bg-surface border-border grow",
        dense ? "px-1 py-0" : "p-1",
        className,
      )}
    >
      <Text text={title} weight="semibold" className="fg-heading" />
      {description === undefined ? null : <Text text={description} className="fg-muted" />}
      <Column className={dense ? "col gap-0 pt-1" : "col gap-1 pt-1"}>{children}</Column>
    </Card>
  );
}

interface SplitProps {
  readonly columns: number;
  readonly children: ReactNode;
}

/** Side by side on wide viewports, stacked below `WIDE_COLUMNS`. */
export function Split({ columns, children }: SplitProps): ReactElement {
  return <Row className={cx(columns >= WIDE_COLUMNS ? "row" : "col", "gap-1")}>{children}</Row>;
}

/** A labelled row of controls inside a demo. */
export function Line({ children }: { readonly children: ReactNode }): ReactElement {
  return <Row className="row gap-1 items-center">{children}</Row>;
}
