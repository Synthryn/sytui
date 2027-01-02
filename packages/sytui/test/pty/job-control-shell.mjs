/**
 * The `bash` arguments for a job-control shell that runs `command` and types `fg` once it reads a
 * line. A suspend is refused without one. The shell's own job notices are kept off the screen.
 *
 * `setsLineMode`: whether the shell sets the terminal's line mode before it reads, as one with a
 * prompt does. By itself this one does so on some systems only.
 *
 * `wait` returns once the shell itself knows that the job is stopped. After a continue in the
 * background it still takes the job for running until every thread of the app has stopped, which is
 * later than the app's state says, and its `fg` does not continue a job it takes for running.
 */
export const jobControlShell = (command, { setsLineMode = false } = {}) => [
  "--norc",
  "--noprofile",
  "-i",
  "-c",
  `exec 3>&2 2>/dev/null; "$0" "$@" 2>&3 3>&-; s=$?; while [ $s -gt 128 ]; do ${setsLineMode ? "stty sane; echo taken; " : ""}read -r _; wait %%; fg >/dev/null; s=$?; done; exit $s`,
  ...command,
];
