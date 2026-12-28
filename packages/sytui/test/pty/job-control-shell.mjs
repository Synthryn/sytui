/**
 * The `bash` arguments for a job-control shell that runs `command` and types `fg` once it reads a
 * line. A suspend is refused without one. The shell's own job notices are kept off the screen.
 */
export const jobControlShell = (command) => [
  "--norc",
  "--noprofile",
  "-i",
  "-c",
  'exec 3>&2 2>/dev/null; "$0" "$@" 2>&3 3>&-; s=$?; while [ $s -gt 128 ]; do read -r _; fg >/dev/null; s=$?; done; exit $s',
  ...command,
];
