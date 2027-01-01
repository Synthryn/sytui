// The floor of a key press: a raw-mode program that writes its count back in the same callback. What
// the Counter takes beyond this is SyTUI's own share; the rest is the PTY, Node and the machine.
let count = 0;
process.stdin.setRawMode(true);
process.stdin.on("data", () => {
  count += 1;
  process.stdout.write(`\x1b[1;1Hcount: ${count}`);
});
process.on("SIGINT", () => process.exit(0));
process.stdout.write("\x1b[2J\x1b[1;1Hcount: 0");
