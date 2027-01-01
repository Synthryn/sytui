import { spawn } from "node:child_process";
import { Socket } from "node:net";
import { dirname, win32 } from "node:path";
import { environmentValue } from "../env/env.ts";
import { ConsoleFolderError } from "./folder-shared.ts";

/**
 * Who has rights on the folder of running apps and on the files in it, on Windows. Node cannot tell,
 * and `icacls` leaves the owner out, so the PowerShell that is part of Windows reads it.
 */

/** A running question to Windows. */
export interface AccessQuestion {
  readonly answer: Promise<string>;
  /** Ends it; the answer then rejects. */
  stop(): void;
  /** The process no longer waits for the answer before it ends. */
  unref(): void;
}

/** With a pid, the folder is made where it is missing, and an empty file for that app in it. */
export type AskAccess = (folder: string, newPid: number | null) => AccessQuestion;

const SYSTEM = "S-1-5-18";
const ADMINISTRATORS = "S-1-5-32-544";
/** Windows itself as the owner of its own folders, the root of its drive among them. */
const TRUSTED_INSTALLER = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";

/**
 * Constant: what varies comes in variables. It names accounts by SID, which no language changes. No
 * cmdlets: with so few variables PowerShell searches for the modules of one for half a minute. What
 * it makes carries its own list and owner from the start; an elevated shell would otherwise make
 * Administrators the owner.
 */
const SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$folder = $env:CONSOLE_FOLDER
$newPid = $env:CONSOLE_PID
$sid = [System.Security.Principal.SecurityIdentifier]
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$out = [System.Text.StringBuilder]::new()
function Protect($security, $inherit) {
  $security.SetAccessRuleProtection($true, $false)
  $security.SetOwner($me)
  foreach ($one in @($me.Value, '${SYSTEM}', '${ADMINISTRATORS}')) {
    $security.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new(
      [System.Security.Principal.SecurityIdentifier]::new($one),
      [System.Security.AccessControl.FileSystemRights]::FullControl,
      [System.Security.AccessControl.InheritanceFlags]$inherit,
      [System.Security.AccessControl.PropagationFlags]::None,
      [System.Security.AccessControl.AccessControlType]::Allow))
  }
}
function Show($name, $security) {
  [void]$out.AppendLine($name)
  [void]$out.AppendLine("owner $($security.GetOwner($sid).Value)")
  foreach ($rule in $security.GetAccessRules($true, $true, $sid)) {
    $kind = if ([int]$rule.AccessControlType -eq 0) { 'allow' } else { 'deny' }
    $scope = if (([int]$rule.PropagationFlags -band 2) -eq 0) { 'here' } else { 'below' }
    [void]$out.AppendLine("$kind $($rule.IdentityReference.Value) $([int]$rule.FileSystemRights) $scope")
  }
}
if ($newPid) {
  # Looked at before anything is made: that would come to be where a link leads.
  foreach ($one in @([System.IO.Path]::GetDirectoryName($folder), $folder)) {
    try { $attributes = [int][System.IO.File]::GetAttributes($one) }
    catch [System.IO.FileNotFoundException], [System.IO.DirectoryNotFoundException] { continue }
    if ($attributes -band 0x400) { throw 'a link' }
  }
  if (-not [System.IO.Directory]::Exists($folder)) {
    $security = [System.Security.AccessControl.DirectorySecurity]::new()
    Protect $security 3
    [void][System.IO.Directory]::CreateDirectory($folder, $security)
  }
  $file = [System.IO.Path]::Combine($folder, "$newPid.json")
  $security = [System.Security.AccessControl.FileSecurity]::new()
  Protect $security 0
  [System.IO.FileStream]::new($file, [System.IO.FileMode]::CreateNew,
    [System.Security.AccessControl.FileSystemRights]::Write, [System.IO.FileShare]::Read,
    4096, [System.IO.FileOptions]::None, $security).Dispose()
  $files = @($file)
} else {
  $files = [System.IO.Directory]::GetFiles($folder, '*.json')
}
[void]$out.AppendLine("me $($me.Value)")
$drive = [System.IO.DriveInfo]::new([System.IO.Path]::GetPathRoot($folder))
[void]$out.AppendLine("drive $([int]$drive.DriveType)")
$above = [System.IO.Path]::GetDirectoryName($folder)
for ($steps = 1; $above; $steps++) {
  Show "above $steps" ([System.IO.Directory]::GetAccessControl($above))
  $above = [System.IO.Path]::GetDirectoryName($above)
}
Show 'folder' ([System.IO.Directory]::GetAccessControl($folder))
foreach ($file in $files) {
  $name = [System.IO.Path]::GetFileNameWithoutExtension($file)
  if ($name -notmatch '^[1-9][0-9]{0,9}$') { continue }
  # An app that ends takes its file away.
  try { $security = [System.IO.File]::GetAccessControl($file) } catch { continue }
  Show "file $name" $security
  try {
    $process = [System.Diagnostics.Process]::GetProcessById([int]$name)
    [void]$out.AppendLine("process $($process.StartTime.ToFileTimeUtc())")
  } catch { continue }
}
[void]$out.AppendLine('end')
[System.Console]::Out.Write($out.ToString())
`;

/**
 * What PowerShell itself needs. Node adds a few more on its own, `PATH` among them; the rest of the
 * app's environment is not its business.
 */
const POWERSHELL_VARIABLES = ["SystemRoot", "windir", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA"];

const LONGEST_ANSWER = 1_048_576;

export const askWindows: AskAccess = (folder, newPid) => {
  const root = environmentValue("SystemRoot");
  if (root === undefined || !win32.isAbsolute(root)) {
    throw new ConsoleFolderError("the folder of Windows is not known: SystemRoot is not set");
  }
  const env: Record<string, string> = {
    CONSOLE_FOLDER: folder,
    ...(newPid === null ? {} : { CONSOLE_PID: String(newPid) }),
  };
  for (const name of POWERSHELL_VARIABLES) {
    const value = environmentValue(name);
    if (value !== undefined) env[name] = value;
  }
  const system = win32.join(root, "System32");
  const child = spawn(
    win32.join(system, "WindowsPowerShell", "v1.0", "powershell.exe"),
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(SCRIPT, "utf16le").toString("base64"),
    ],
    // Windows also looks for libraries in the current folder, which here could be anybody's.
    { cwd: system, env, stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
  );
  return {
    answer: new Promise((resolve, reject) => {
      let output = "";
      const failed = (how: string): void =>
        reject(
          new ConsoleFolderError(
            `${folder} is not used: Windows did not tell who owns it (${how})`,
          ),
        );
      child.stdout.setEncoding("latin1").on("data", (chunk: string) => {
        output += chunk;
        if (output.length > LONGEST_ANSWER) child.kill();
      });
      child.once("error", (cause) => failed(cause.message));
      child.once("close", (code) => {
        if (code === 0) resolve(output);
        else failed(`PowerShell ended with ${code ?? "a signal"}`);
      });
    }),
    stop: () => void child.kill(),
    unref: () => {
      child.unref();
      if (child.stdout instanceof Socket) child.stdout.unref();
    },
  };
};

interface Rule {
  readonly allows: boolean;
  readonly sid: string;
  readonly rights: number;
  /** False for one that holds only for what is made inside. */
  readonly here: boolean;
}

interface AccessList {
  readonly owner: string;
  readonly rules: Rule[];
  process: string | null;
}

const DELETE = 0x01_0000;
/** Delete what is inside, change the list, take ownership, and all or any writing. */
const REPLACES_INSIDE = 0x40 | 0x04_0000 | 0x08_0000 | 0x1000_0000 | 0x4000_0000;
/**
 * As `DriveInfo` numbers them: unknown, without a root, and of the network. On another computer its
 * administrators could read the secret, which would also travel there.
 */
const NOT_OF_THIS_COMPUTER = ["0", "1", "4"];

/**
 * The pids whose files only this user can use, each with when its process started, null where
 * Windows tells of none. Throws where anybody else has a hand in the folder.
 */
export function privateFiles(answer: string, folder: string): ReadonlyMap<number, string | null> {
  const { me, drive, lists } = parse(answer, folder);
  if (NOT_OF_THIS_COMPUTER.includes(drive)) {
    throw new ConsoleFolderError(`${folder} is not used: it is not on a drive of this computer`);
  }
  const trusted = new Set([me, SYSTEM, ADMINISTRATORS]);
  const isPrivate = ({ owner, rules }: AccessList): boolean =>
    owner === me &&
    rules.every(({ allows, sid }) => !allows || trusted.has(sid)) &&
    // A missing list lets everybody in and can look like an empty one.
    rules.some(({ allows, sid }) => allows && sid === me);
  const own = lists.get("folder");
  if (own === undefined || !lists.has("above 1")) throw unreadable(folder);
  if (own.owner !== me) {
    throw new ConsoleFolderError(`${folder} is not used: it belongs to another user`);
  }
  if (!isPrivate(own)) {
    throw new ConsoleFolderError(
      `${folder} is not used: other users have rights on it; remove it and start the app again`,
    );
  }
  trusted.add(TRUSTED_INSTALLER);
  let above = folder;
  for (let steps = 1; ; steps += 1) {
    const list = lists.get(`above ${steps}`);
    if (list === undefined) break;
    above = dirname(above);
    // Nobody can delete or rename the root of a drive. Other drives than that of Windows often give
    // every user this right there, which then only matters for the folders that inherit it.
    const isRoot = !lists.has(`above ${steps + 1}`);
    const replaces = isRoot ? REPLACES_INSIDE : REPLACES_INSIDE | DELETE;
    if (
      !trusted.has(list.owner) ||
      list.rules.some(
        ({ allows, sid, rights, here }) =>
          allows && here && !trusted.has(sid) && (rights & replaces) !== 0,
      )
    ) {
      throw new ConsoleFolderError(
        `${folder} is not used: other users can replace ${isRoot ? "what is in" : "it at"} ${above}`,
      );
    }
  }
  return new Map(
    [...lists].flatMap(([name, list]) => {
      const pid = /^file (\d+)$/u.exec(name)?.[1];
      return pid !== undefined && isPrivate(list) ? [[Number(pid), list.process] as const] : [];
    }),
  );
}

function unreadable(folder: string): ConsoleFolderError {
  return new ConsoleFolderError(`${folder} is not used: its access list cannot be read`);
}

function parse(
  answer: string,
  folder: string,
): {
  readonly me: string;
  readonly drive: string;
  readonly lists: ReadonlyMap<string, AccessList>;
} {
  const lines = answer.trimEnd().split(/\r?\n/u);
  const me = /^me (S-1(?:-\d+)+)$/u.exec(lines.shift() ?? "")?.[1];
  const drive = /^drive (\d)$/u.exec(lines.shift() ?? "")?.[1];
  if (me === undefined || drive === undefined || lines.pop() !== "end") throw unreadable(folder);
  const lists = new Map<string, AccessList>();
  let list: AccessList | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (/^(?:above \d+|folder|file \d+)$/u.test(line) && !lists.has(line)) {
      index += 1;
      const owner = /^owner (S-1(?:-\d+)+)$/u.exec(lines[index] ?? "")?.[1];
      if (owner === undefined) throw unreadable(folder);
      list = { owner, rules: [], process: null };
      lists.set(line, list);
      continue;
    }
    if (list === null) throw unreadable(folder);
    const started = /^process (\d+)$/u.exec(line)?.[1];
    if (started !== undefined) {
      list.process = started;
      continue;
    }
    const [, kind, sid, rights, scope] =
      /^(allow|deny) (S-1(?:-\d+)+) (-?\d+) (here|below)$/u.exec(line) ?? [];
    if (sid === undefined) throw unreadable(folder);
    list.rules.push({
      allows: kind === "allow",
      sid,
      rights: Number(rights),
      here: scope === "here",
    });
  }
  return { me, drive, lists };
}
