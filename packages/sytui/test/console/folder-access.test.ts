import { describe, expect, it } from "vitest";
import { privateFiles } from "../../src/console/folder-access.ts";

const FOLDER = "/home/sytui/console";
const ME = "S-1-5-21-1111-2222-3333-1001";
const OTHER = "S-1-5-21-1111-2222-3333-1002";
const EVERYONE = "S-1-1-0";
const FULL = 2_032_127;
const READ = 1_179_785;

const allow = (sid: string, rights = FULL, scope = "here"): string =>
  `allow ${sid} ${rights} ${scope}`;
const OWN = [`owner ${ME}`, allow(ME), allow("S-1-5-18"), allow("S-1-5-32-544")];

const INSTALLER = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
/** As on the drive of Windows, where users may make folders and rule in them. */
const ROOT = [
  `owner ${INSTALLER}`,
  allow("S-1-5-18"),
  allow("S-1-5-11", 4),
  allow("S-1-5-11", -536_805_376, "below"),
];
const MODIFY = 0x13_01bf;

interface Lists {
  readonly drive?: string;
  /** From the folder above up to the root of the drive. */
  readonly above?: readonly (readonly string[])[];
  readonly folder?: readonly string[];
  readonly files?: readonly string[];
}

function answer({ drive = "3", above = [OWN, ROOT], folder = OWN, files = [] }: Lists): string {
  const chain = above.flatMap((list, index) => [`above ${index + 1}`, ...list]);
  return [`me ${ME}`, `drive ${drive}`, ...chain, "folder", ...folder, ...files, "end", ""].join(
    "\r\n",
  );
}

describe("what Windows says of the folder of running apps", () => {
  it("names the files that are this user's alone, each with its process", () => {
    const files = [
      "file 1",
      ...OWN,
      "process 133700",
      "file 2",
      ...OWN,
      "file 3",
      ...OWN,
      allow(EVERYONE, READ),
      "process 1",
      "file 4",
      `owner ${OTHER}`,
      allow(ME),
      "process 1",
      "file 5",
      "owner S-1-5-32-544",
      allow(ME),
      "process 1",
      "file 6",
      `owner ${ME}`,
      "process 1",
      "file 7",
      ...OWN,
      `deny ${EVERYONE} ${FULL} here`,
      "process 7",
    ];

    expect([...privateFiles(answer({ files }), FOLDER)]).toEqual([
      [1, "133700"],
      [2, null],
      [7, "7"],
    ]);
  });

  it.each([
    ["belongs to another user", { folder: [`owner ${OTHER}`, allow(ME)] }, "belongs to another"],
    ["is open to read", { folder: [...OWN, allow(EVERYONE, READ)] }, "other users have rights"],
    ["is open below", { folder: [...OWN, allow(OTHER, READ, "below")] }, "other users have rights"],
    ["has no list", { folder: [`owner ${ME}`] }, "other users have rights"],
    ["can be replaced", { above: [[...OWN, allow(OTHER, 0x40)], ROOT] }, "can replace it at"],
    ["can be moved", { above: [[...OWN, allow(OTHER, 0x1_0000)], ROOT] }, "can replace it at"],
    ["can be taken", { above: [[...OWN, allow(OTHER, 0x8_0000)], ROOT] }, "can replace it at"],
    ["lies in one of another user", { above: [[`owner ${OTHER}`], ROOT] }, "can replace it at"],
    ["lies in one open to all", { above: [[...OWN, allow(EVERYONE)], ROOT] }, "can replace it at"],
    [
      "lies far below one that can be moved",
      { above: [OWN, OWN, [...OWN, allow(OTHER, MODIFY)], ROOT] },
      "can replace it at /",
    ],
    [
      "lies on a drive where others can delete",
      { above: [OWN, [...ROOT, allow(OTHER, 0x40)]] },
      "can replace what is in",
    ],
    ["is on a drive of the network", { drive: "4" }, "not on a drive of this"],
  ])("refuses the folder when it %s", (_what, lists, message) => {
    expect(() => privateFiles(answer(lists), FOLDER)).toThrow(message);
  });

  it("takes a folder above in which others may look, or own what they make", () => {
    const parent = [...OWN, allow(EVERYONE, READ), allow("S-1-3-0", FULL, "below")];

    expect(privateFiles(answer({ above: [parent, ROOT] }), FOLDER).size).toBe(0);
  });

  it("takes a drive whose root everybody may change, which nobody can move", () => {
    const root = [`owner S-1-5-18`, allow("S-1-5-11", MODIFY)];

    expect(privateFiles(answer({ above: [OWN, root] }), FOLDER).size).toBe(0);
  });

  it.each([
    ["nothing", ""],
    ["half an answer", answer({}).replace("end", "")],
    ["no user", answer({}).replace(`me ${ME}`, "")],
    ["no folder", answer({}).replace("folder", "above 3")],
    ["nothing above", answer({ above: [] })],
    ["no drive", answer({}).replace("drive 3\r\n", "")],
    ["a name for a number", answer({}).replace(`allow ${ME}`, "allow Administratoren")],
    ["another line", answer({ files: ["Zugriff verweigert"] })],
  ])("refuses the folder when it says %s", (_what, text) => {
    expect(() => privateFiles(text, FOLDER)).toThrow("cannot be read");
  });
});
