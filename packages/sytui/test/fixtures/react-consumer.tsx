/** @jsxImportSource @synthryn/sytui */
import { useState, type ReactElement } from "react";
import {
  Autocomplete,
  Button,
  Cell,
  Column,
  ListBox,
  ListBoxItem,
  Menu,
  MenuItem,
  Row,
  SearchField,
  Input,
  Table,
  TableBody,
  TableHeader,
} from "@synthryn/sytui";
import { render } from "@synthryn/sytui/testing";

let calls = 0;
function Counter(): ReactElement {
  const [count, setCount] = useState(0);
  return (
    <div className="flex-col">
      <span>Installed React SDK</span>
      <Button
        aria-label="increment"
        onPress={() => {
          setCount((current) => current + 1);
          calls += 1;
        }}
      >
        {String(count)}
      </Button>
    </div>
  );
}

const chosen: string[] = [];
function Palette(): ReactElement {
  return (
    <Autocomplete>
      <SearchField aria-label="command search" autoFocus>
        <Input />
      </SearchField>
      <Menu aria-label="commands">
        <MenuItem id="profiles" onAction={() => void chosen.push("profiles")}>
          Profiles
        </MenuItem>
        <MenuItem id="project.build" onAction={() => void chosen.push("project.build")}>
          Build project
        </MenuItem>
      </Menu>
    </Autocomplete>
  );
}

const view = await render(<Counter />, { columns: 40, rows: 16 });
try {
  if (!view.frame().includes("Installed React SDK")) {
    throw new Error("React TSX did not reach the native rendered frame");
  }
  await view.user.keyboard("{Tab}{Enter}");
  if (calls !== 1) throw new Error("installed React action binding did not dispatch");
  if (!view.frame().includes("1"))
    throw new Error("React state update did not reach the native frame");

  await view.rerender(
    <div className="flex-col">
      <ListBox aria-label="rows">
        <ListBoxItem id="packed">Packed virtual row</ListBoxItem>
      </ListBox>
      <Table aria-label="grid">
        <TableHeader>
          <Column id="name" isRowHeader>
            Name
          </Column>
        </TableHeader>
        <TableBody>
          <Row id="packed">
            <Cell>Packed grid cell</Cell>
          </Row>
        </TableBody>
      </Table>
    </div>,
  );
  const collections = view.frame();
  if (!collections.includes("Packed virtual row") || !collections.includes("Packed grid cell")) {
    throw new Error("installed React collections did not reach the native frame");
  }

  await view.rerender(<Palette />);
  view.getByRole("searchbox", { name: "command search" });
  await view.user.press(view.getByText("Build project"));
  if (chosen.splice(0).join(",") !== "project.build") {
    throw new Error("packed palette pointer activation lost identity or dispatched more than once");
  }
  await view.user.type("Profiles");
  if (view.queryByText("Build project") !== null) {
    throw new Error("packed palette query did not filter results");
  }
  await view.user.keyboard("{ArrowDown}{Enter}");
  if (chosen.splice(0).join(",") !== "profiles") {
    throw new Error(
      "packed palette keyboard activation lost identity or dispatched more than once",
    );
  }
} finally {
  await view.unmount();
}
