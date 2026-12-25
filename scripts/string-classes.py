#!/usr/bin/env python3
"""string-classes.py SRC [--fix]

Lists every use of a styled library component whose `className` is a string, or an expression that
is not written as a function. Such a `className` used to replace the component's default classes; it
now adds to them. `--fix` rewrites each one to the function form, which still replaces them, so the
screen stays as it was.
"""

import collections
import os
import re
import sys

# Their defaults are at most a colour or a weight.
PLAIN = {"Heading", "Text", "Label", "Keyboard", "Separator", "Image", "ThemeProvider", "Provider", "Form", "Link"}
IMPORT = re.compile(r'import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*"@synthryn/sytui"')
# An arrow or `function` expression, parameter defaults included: `({ defaultClassName = "" }) => ...`.
FUNCTION = re.compile(r"(?:async\s+)?(?:function\b|(?:\((?:[^()]|\([^()]*\))*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>)")


def closing(text, start, is_end):
    """The index of the first character past `start`, outside any braces, for which `is_end` holds."""
    depth = 0
    for index in range(start, len(text)):
        if depth == 0 and is_end(text, index):
            return index
        depth += {"{": 1, "}": -1}.get(text[index], 0)
    return len(text)


def rewrite(source):
    """`source` in the function form, and the name of each component that was rewritten."""
    names = {}
    for imported in IMPORT.finditer(source):
        for part in imported.group(1).split(","):
            words = part.split()
            if words and words[0] != "type":
                names[words[-1]] = words[0]
    used = []
    for local, real in names.items():
        if not real[0].isupper() or real in PLAIN:
            continue
        for element in reversed(list(re.finditer(r"<" + re.escape(local) + r"\b", source))):
            end = closing(source, element.end(), lambda text, i: text[i] == ">" and text[i - 1] != "=")
            tag = source[element.end() : end]
            attribute = re.search(r"\bclassName=(\"[^\"]*\"|\{)", tag)
            if attribute is None:
                continue
            if attribute.group(1) == "{":
                brace = closing(tag, attribute.end(), lambda text, i: text[i] == "}")
                body = tag[attribute.end() : brace].strip()
                if FUNCTION.match(body):
                    continue
                stop = brace + 1
                # An expression that can be `undefined` keeps falling back to the defaults.
                value = f"({{ defaultClassName }}) => ({body}) ?? defaultClassName"
            else:
                stop = attribute.end()
                value = f"() => {attribute.group(1)}"
            used.append(real)
            start = element.end() + attribute.start()
            source = source[:start] + f"className={{{value}}}" + source[element.end() + stop :]
    return source, used


def main(arguments):
    fix = "--fix" in arguments
    roots = [argument for argument in arguments if argument != "--fix"]
    if len(roots) != 1 or not os.path.isdir(roots[0]):
        sys.exit("usage: string-classes.py SRC [--fix]")
    hits = collections.Counter()
    files = {}
    for directory, folders, entries in os.walk(roots[0]):
        folders[:] = [folder for folder in folders if folder not in {"node_modules", "dist", "testing"}]
        for entry in entries:
            if not entry.endswith((".tsx", ".ts")) or ".test." in entry:
                continue
            path = os.path.join(directory, entry)
            with open(path, encoding="utf-8", newline="") as file:
                source = file.read()
            changed, used = rewrite(source)
            if not used:
                continue
            hits.update(used)
            files[os.path.relpath(path, roots[0])] = used
            if fix:
                with open(path, "w", encoding="utf-8", newline="") as file:
                    file.write(changed)
    print(sum(hits.values()), "uses in", len(files), "files:", dict(hits.most_common()))
    for name, used in sorted(files.items()):
        print("  ", name, ", ".join(used))


if __name__ == "__main__":
    main(sys.argv[1:])
