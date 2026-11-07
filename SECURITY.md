# Reporting a security problem

Please report suspected vulnerabilities privately to the SyTUI maintainers
before opening a public issue. If the hosting service provides private security
advisories, use that channel. Include:

- the SyTUI version or commit;
- operating system, Node.js version, and terminal emulator;
- a minimal reproduction and exact commands;
- the affected package and public entry point; and
- the security impact and any required capabilities.

Do not include credentials, private terminal transcripts, or other secrets in a
report. Redact them from reproductions and attach only the smallest necessary
fixture.

## Areas of interest

Reports are especially useful when they demonstrate terminal escape-sequence
injection, parser denial of service, unsafe terminal restoration, capability
confusion, stale input crossing a session boundary, or a packed consumer loading
an unintended private module. SyTUI does not grant an application a sandbox;
callers remain responsible for the code and callbacks they run.

Dependency advisories can be checked with `npm audit`. A dependency report
without an exploitable SyTUI impact is still useful, but please identify the
affected package and reachable code path.

Private Node worker roots and cleanup journals do not use `NODE_ENV` or
`SYTUI_TEST_PRIVATE_RUNTIME_ROOT`. The runtime always selects the canonical
temporary parent plus `sytui-private-runtime-<uid>`; the scavenger cursor always
uses the attested `HOME/.sytui` directory. Tests isolate these same paths with
owned temporary parents and homes, without relaxing canonicalization,
ownership, mode, symlink, or retained-identity checks.
