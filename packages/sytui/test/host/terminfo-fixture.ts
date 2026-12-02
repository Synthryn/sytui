/** A minimal compiled terminfo entry whose string table does or does not define `cup`. */
export function compiledTerminfo(withCup: boolean): Buffer {
  const names = Buffer.from("fixture\0");
  const booleans = 1;
  const strings = 12;
  const table = Buffer.from("\x1b[%i%p1%d;%p2%dH\0");
  const header = Buffer.alloc(12);
  header.writeUInt16LE(0x011a, 0);
  header.writeUInt16LE(names.length, 2);
  header.writeUInt16LE(booleans, 4);
  header.writeUInt16LE(0, 6);
  header.writeUInt16LE(strings, 8);
  header.writeUInt16LE(table.length, 10);
  const offsets = Buffer.alloc(strings * 2, 0xff);
  if (withCup) offsets.writeUInt16LE(0, 10 * 2);
  // names + one boolean is 9 bytes: a pad byte aligns the offsets.
  return Buffer.concat([header, names, Buffer.alloc(booleans), Buffer.alloc(1), offsets, table]);
}
