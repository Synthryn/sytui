# Fuzz targets

Coverage-guided fuzzing (libFuzzer through `cargo-fuzz`, AddressSanitizer on) of the code that
reads bytes it does not control. The crate is its own workspace: it needs a nightly compiler and
does not touch the pinned stable toolchain or the workspace lints.

| Target           | Entry points                                                                                                                     | Who controls the input                                                          |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `terminal_input` | `InputParser::feed/advance/eof`, `parse_key`, `parse_mouse_with_encoding`, the reply parsers, `TerminalEventAssembler::assemble` | The terminal, and any program or file whose output reaches it                   |
| `child_vt`       | `ChildVtSurface::feed/resize/finish`, `parse_child_vt`                                                                           | The child process of an embedded terminal                                       |
| `css`            | `decode_program_record`, `lower_programs`, `supports_query`, `parse_chain`, `tokenize_utility_list`                              | Class names and CSS values (application code, model output rendered as classes) |
| `markdown`       | `sytui_engine_markup::parse`, `diff`                                                                                             | Model output, files                                                             |
| `highlight`      | `sytui_engine_markup::highlight`                                                                                                 | Model output, files                                                             |
| `image_decode`   | `sytui_engine_text::decode_image` with the default limits                                                                        | Image files and attachments                                                     |
| `protocol`       | `MutationBatch::decode`, `EventBatch::decode`, `decode_style_authoring`, `canvas_path::decode`                                    | The JS side of the native boundary                                              |
| `text_flow`      | `sytui_engine_layout::paint_text`                                                                                                | Any text on screen                                                              |

```sh
cargo install cargo-fuzz --locked --version 0.13.2
rustup toolchain install nightly-2026-09-21 --profile minimal     # the nightly CI already pins
python3 fuzz/seed_corpus.py                                        # corpora from the unit tests
cargo +nightly-2026-09-21 fuzz run terminal_input -- -dict=fuzz/dict/terminal.dict \
    -max_len=4096 -timeout=10 -max_total_time=600 -fork=2 -ignore_crashes=1
cargo +nightly-2026-09-21 fuzz run child_vt -- -dict=fuzz/dict/terminal.dict -max_len=4096 -timeout=10
cargo +nightly-2026-09-21 fuzz run css -- -dict=fuzz/dict/css.dict -max_len=2048 -timeout=10
cargo +nightly-2026-09-21 fuzz run markdown -- -max_len=8192 -timeout=10
cargo +nightly-2026-09-21 fuzz run highlight -- -max_len=8192 -timeout=25
cargo +nightly-2026-09-21 fuzz run image_decode -- -max_len=65536 -timeout=25
cargo +nightly-2026-09-21 fuzz run protocol -- -dict=fuzz/dict/protocol.dict -max_len=4096 -timeout=10
cargo +nightly-2026-09-21 fuzz run text_flow -- -max_len=512 -timeout=10
./fuzz/replay.sh    # what pull requests run: build all targets, replay fuzz/regressions/
```

A crash is written to `fuzz/artifacts/<target>/`. Reproduce it with
`cargo +nightly fuzz run <target> fuzz/artifacts/<target>/<file>`, shrink it with
`cargo +nightly fuzz tmin <target> <file>`, fix the bug, then copy the shrunk input to
`fuzz/regressions/<target>/` so that every pull request replays it.

Fuzz builds turn on debug assertions and overflow checks, which release builds do not have: an
`attempt to add with overflow` report is a wrong value in release, not a crash.
