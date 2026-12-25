#!/usr/bin/env python3
"""Seed the fuzz corpora from the repository's own tests.

Usage: python3 fuzz/seed_corpus.py            (run from the repository root)

Every seed is written to fuzz/corpus/<target>/seed-<sha1>. String and byte-string literals are
lifted out of the Rust test sources, so the corpora start from the same sequences, values and
documents the unit tests already exercise. Image seeds need Pillow; without it that corpus is
left with the two signatures only.
"""
import glob
import hashlib
import io
import json
import os
import re
import struct
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CORPUS = os.path.join(ROOT, "fuzz", "corpus")

LITERAL = re.compile(rb'(b?)"((?:[^"\\]|\\.)*)"', re.S)
RAW = re.compile(rb'(b?)r(#*)"(.*?)"\2', re.S)
ESCAPE = re.compile(rb'\\(x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]{1,6}\}|u[0-9a-fA-F]{4}|\r?\n\s*|.)', re.S)
SIMPLE = {b"n": b"\n", b"r": b"\r", b"t": b"\t", b"0": b"\0", b"\\": b"\\", b'"': b'"', b"'": b"'",
          b"e": b"\x1b"}


def unescape(body: bytes, is_bytes: bool) -> bytes:
    def replace(match: re.Match) -> bytes:
        token = match.group(1)
        if token[:1] == b"x":
            value = int(token[1:], 16)
            return bytes([value]) if is_bytes or value < 0x80 else chr(value).encode()
        if token[:1] == b"u":
            digits = token[1:].strip(b"{}").replace(b"_", b"")
            try:
                return chr(int(digits, 16)).encode("utf-8", "surrogatepass")
            except (ValueError, OverflowError):
                return b""
        if token[:1] in (b"\n", b"\r"):
            return b""
        return SIMPLE.get(token, token)
    return ESCAPE.sub(replace, body)


def literals(patterns):
    """Decoded string and byte-string literals of the files matching the glob patterns."""
    found = []
    for pattern in patterns:
        for path in sorted(glob.glob(os.path.join(ROOT, pattern), recursive=True)):
            with open(path, "rb") as handle:
                source = handle.read()
            for match in RAW.finditer(source):
                found.append(match.group(3))
            for match in LITERAL.finditer(source):
                found.append(unescape(match.group(2), match.group(1) == b"b"))
    return [value for value in dict.fromkeys(found) if value]


def write(target: str, data: bytes) -> None:
    directory = os.path.join(CORPUS, target)
    os.makedirs(directory, exist_ok=True)
    with open(os.path.join(directory, "seed-" + hashlib.sha1(data).hexdigest()), "wb") as handle:
        handle.write(data)


def has_control(value: bytes) -> bool:
    return any(byte < 0x20 or byte == 0x7f or 0x80 <= byte < 0xa0 for byte in value)


def terminal_input() -> None:
    values = literals([
        "crates/sytui-terminal/src/key/**/*.rs",
        "crates/sytui-terminal/src/key.rs",
        "crates/sytui-terminal/src/records.rs",
        "crates/sytui-terminal/src/kitty/capability/**/*.rs",
        "crates/sytui-terminal/src/geometry_probe/**/*.rs",
        "crates/sytui-terminal/src/geometry_probe.rs",
        "crates/sytui-terminal/src/cursor_position_probe.rs",
        "crates/sytui-terminal/src/synchronized_output_probe.rs",
        "crates/sytui-terminal/tests/*.rs",
        "showcase/test/pty-hostile.test.mjs",
    ])
    for value in values:
        if len(value) <= 4096 and has_control(value):
            # 0x01: SGR mouse, one chunk. 0x05: byte by byte. 0x32: pixel mouse, 5 s gaps.
            for control in (0x01, 0x05, 0x32):
                write("terminal_input", bytes([control]) + value)


def child_vt() -> None:
    values = literals([
        "crates/sytui-terminal/src/child_vt/**/*.rs",
        "crates/sytui-terminal/src/child_vt.rs",
        "crates/sytui-terminal/src/child_vt_model/**/*.rs",
        "crates/sytui-terminal/src/child_vt_surface.rs",
        "crates/sytui-terminal/src/child_pty/**/*.rs",
        "crates/sytui-terminal/tests/child*.rs",
        "crates/sytui-native-session/src/**/child*.rs",
    ])
    for value in values:
        if len(value) <= 4096 and (has_control(value) or len(value) > 8):
            write("child_vt", bytes([79, 23, 0]) + value)
            write("child_vt", bytes([19, 5, 5]) + value)


def text(value: str) -> bytes:
    data = value.encode()
    return struct.pack("<I", len(data)) + data


def program_packet(declarations) -> bytes:
    """One `SYTP` program record, as `decode_program_record` reads it."""
    packet = b"SYTP\0\0\x04\0" + struct.pack("<I", 1) + text("class") + text("fuzz")
    packet += struct.pack("<I", len(declarations))
    for prop, value in declarations:
        packet += text(prop) + text(value) + b"\0" + text("utilities")
        packet += struct.pack("<IIII", 0, 1, 0, 0)
    packet += b"\0" + struct.pack("<I", 0) + text("self") + b"\0" + struct.pack("<I", 0)
    packet += struct.pack("<I", 0)
    packet += text("tailwindcss@4.3.5") + text("") + text(".fuzz")
    return packet


PROPERTIES = ["width", "color", "background-image", "box-shadow", "filter", "transform",
              "grid-template-columns", "transition", "margin", "font-size", "border"]


def css() -> None:
    sources = [
        "crates/sytui-engine/tests/style_css_*.rs",
        "crates/sytui-engine/tests/style_css_common/*.rs",
        "crates/sytui-engine-css/src/**/*.rs",
    ]
    pair = re.compile(rb'"([a-z-]{2,40})"\s*,\s*"((?:[^"\\]|\\.){1,200})"')
    pairs = []
    for pattern in sources:
        for path in sorted(glob.glob(os.path.join(ROOT, pattern), recursive=True)):
            with open(path, "rb") as handle:
                for match in pair.finditer(handle.read()):
                    try:
                        pairs.append((match.group(1).decode(), unescape(match.group(2), False).decode()))
                    except UnicodeDecodeError:
                        pass
    pairs = list(dict.fromkeys(pairs))
    for prop, value in pairs:
        write("css", b"\x01" + f"{prop}\n{value}".encode())
        write("css", b"\x00" + program_packet([(prop, value)]))
    values = [v for v in literals(sources) if len(v) <= 200 and (b"(" in v or v[:1].isdigit())]
    for index, value in enumerate(values[:400]):
        try:
            decoded = value.decode()
        except UnicodeDecodeError:
            continue
        prop = PROPERTIES[index % len(PROPERTIES)]
        write("css", b"\x01" + f"{prop}\n{decoded}".encode())
    for query in ["(display: grid)", "not (display: grid)", "(color: red) and (width: 1px)",
                  "((color: oklch(0.5 0.1 20)) or (gap: 1rem)) and (not (float: left))",
                  "selector(:has(a))", "(backdrop-filter: blur(4px))"]:
        write("css", b"\x02" + query.encode())
    for chain in ["brightness(1.5) contrast(0.5)", "grayscale(1) hue-rotate(90deg) invert(1)",
                  "saturate(2) sepia(0.3) opacity(0.5)"]:
        write("css", b"\x03" + chain.encode())
    classes = literals([
        "crates/sytui-engine/tests/style_utility_contract.rs",
        "crates/sytui-engine-style/src/style_utility/**/*.rs",
        "crates/sytui-engine-style/src/style_utility.rs",
    ])
    for value in classes:
        if len(value) <= 512:
            write("css", b"\x04" + value)


def markdown() -> None:
    values = literals([
        "crates/sytui-engine-markup/tests/markdown_contract.rs",
        "crates/sytui-engine-markup/tests/diff_contract.rs",
        "crates/sytui-engine-markup/src/markdown.rs",
        "crates/sytui-engine-markup/src/autolink.rs",
    ])
    for value in values:
        if len(value) <= 4096:
            write("markdown", value)
    for path in ["README.md", "CHANGELOG.md", "SECURITY.md"] + sorted(glob.glob("docs/*.md", root_dir=ROOT)):
        try:
            with open(os.path.join(ROOT, path), "rb") as handle:
                write("markdown", handle.read(3000))
        except OSError:
            pass


LANGUAGES = ["rust", "ts", "tsx", "js", "jsx", "python", "bash", "json", "yaml", "toml", "html",
             "css", "go", "c", "cpp", "java", "markdown", "diff", "sql", "ruby", "php", "lua",
             "swift", "kotlin", "zig", "dockerfile", "makefile", "xml", "vue", "svelte", "text",
             "no-such-language"]


def highlight() -> None:
    values = literals([
        "crates/sytui-engine-markup/tests/highlight_contract.rs",
        "crates/sytui-engine-markup/src/highlight.rs",
    ])
    for index, value in enumerate(values):
        if 2 <= len(value) <= 2048:
            for language in (index % len(LANGUAGES), 0, 1, 5, 6, 10):
                write("highlight", bytes([language, 0xf0]) + value)
    samples = {"rust": "crates/sytui-engine-markup/src/diff.rs", "ts": "vitest.base.ts",
               "json": "tsconfig.json", "toml": "rustfmt.toml", "yaml": ".github/workflows/ci.yml",
               "markdown": "SECURITY.md", "js": "scripts/check/check-tiers.mjs",
               "html": "web/index.html", "css": "web/src/styles.css", "bash": "scripts/install.sh"}
    for language, path in samples.items():
        try:
            with open(os.path.join(ROOT, path), "rb") as handle:
                write("highlight", bytes([LANGUAGES.index(language), 0xf0]) + handle.read(2500))
        except OSError:
            pass


def image_decode() -> None:
    write("image_decode", b"\x89PNG\r\n\x1a\n")
    write("image_decode", b"\xff\xd8\xff\xd9")
    try:
        from PIL import Image
    except ImportError:
        print("Pillow missing: image corpus has signatures only", file=sys.stderr)
        return
    def gradient(mode, size):
        image = Image.new("RGBA", size)
        image.putdata([((x * 37) % 256, (y * 91) % 256, (x * y * 13) % 256, (x * 17 + y * 5) % 256)
                       for y in range(size[1]) for x in range(size[0])])
        return image.convert(mode)
    def save(image, fmt, **options):
        out = io.BytesIO()
        image.save(out, fmt, **options)
        data = out.getvalue()
        write("image_decode", data)
        write("image_decode", data[: len(data) * 2 // 3])
    for size in [(1, 1), (8, 8), (33, 17)]:
        for mode in ["RGBA", "RGB", "L", "LA", "P", "1"]:
            save(gradient(mode, size), "PNG")
        save(gradient("P", size), "PNG", transparency=0)
        save(gradient("I;16", size), "PNG")
        save(gradient("RGB", size), "PNG", compress_level=0)
        for mode in ["RGB", "L", "CMYK"]:
            save(gradient(mode, size), "JPEG", quality=60)
            save(gradient(mode, size), "JPEG", quality=85, progressive=True)
        save(gradient("RGB", size), "JPEG", quality=90, subsampling=0)
        save(gradient("RGB", size), "JPEG", quality=30, subsampling=2, optimize=True)


def protocol() -> None:
    with open(os.path.join(ROOT, "spec/sytui/native-slice-manifest.json")) as handle:
        manifest = json.load(handle)
    for vector in manifest["vectors"]:
        data = bytes.fromhex(vector["hex"])
        mode = 1 if data[:4] == b"SYTE" else 0
        write("protocol", bytes([mode]) + data)
    for mode, name in ((2, "style_authoring"), (3, "stylesheet_syntax")):
        path = os.path.join(ROOT, "crates/sytui-protocol/src", name, "generated.rs")
        with open(path) as handle:
            source = handle.read()
        magic = re.search(r'MAGIC: &\[u8; 4\] = b"(....)"', source).group(1).encode()
        digest = re.search(r"DIGEST: \[u8; 32\] = \[(.*?)\];", source, re.S).group(1)
        digest = bytes(int(part, 0) for part in digest.replace("\n", " ").split(",") if part.strip())
        major = int(re.search(r"MAJOR: u16 = (\d+)", source).group(1))
        minor = int(re.search(r"MINOR: u16 = (\d+)", source).group(1))
        header = magic + struct.pack("<HH", major, minor) + digest
        write("protocol", bytes([mode]) + header)
        write("protocol", bytes([mode]) + header + b"\x01" + b"\0" * 16)
        write("protocol", bytes([mode]) + header + struct.pack("<I", 9) + b"a{b:c;}\n " + b"\0" * 8)
    write("protocol", b"\x04\x01" + b"\0" * 12)
    write("protocol", b"\x04\x01\x01\x00\x00\x00\x01" + struct.pack("<ffff", 1.0, 2.0, 30.0, 40.0))


def main() -> None:
    for seed in (terminal_input, child_vt, css, markdown, highlight, image_decode, protocol):
        seed()
    for target in sorted(os.listdir(CORPUS)):
        directory = os.path.join(CORPUS, target)
        files = os.listdir(directory)
        size = sum(os.path.getsize(os.path.join(directory, name)) for name in files)
        print(f"{target:16} {len(files):5} seeds {size:9} bytes")


if __name__ == "__main__":
    main()
