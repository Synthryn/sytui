import type { ComponentDoc } from "../shared/doc.ts";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <Card className="w-full max-w-[44ch]">
    <CardHeader>
      <CardTitle>Backups</CardTitle>
      <CardDescription>Every night at 02:00</CardDescription>
    </CardHeader>
    <CardContent>
      <span>Last run finished in 4 minutes.</span>
    </CardContent>
    <CardFooter>
      <Button>Run now</Button>
    </CardFooter>
  </Card>
);
// #endregion

const doc: ComponentDoc = {
  name: "Card",
  slug: "card",
  group: "Layout",
  description:
    "A raised surface for one subject, with a header, content and a footer for its actions.",
  Demo,
  props: [
    { name: "className", type: "string", description: "Classes merged over the defaults." },
    {
      name: "children",
      type: "ReactNode",
      description: "`CardHeader`, `CardContent` and `CardFooter`; each takes the same two props.",
    },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "none",
    name: "none",
    states: [],
    notes: ["Use a `Heading` in the header when the card starts a section of the page."],
  },
  source: `const Demo = () => (
  <Card className="w-full max-w-[44ch]">
    <CardHeader>
      <CardTitle>Backups</CardTitle>
      <CardDescription>Every night at 02:00</CardDescription>
    </CardHeader>
    <CardContent>
      <span>Last run finished in 4 minutes.</span>
    </CardContent>
    <CardFooter>
      <Button>Run now</Button>
    </CardFooter>
  </Card>
);`,
};

export default doc;
