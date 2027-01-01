# Releasing

`npm run bump:version` sets the versions and writes the changelogs from `.bumpy/`. `npm run bump:publish` builds both packages and
sends them: the compiler to npm (`compiler/npm`, which `dev/package.sh` fills) and the extension to the marketplace. The site is
deployed from `site/` with `pnpm deploy`.

`dev/package.sh` makes the compiler for macOS and Linux, on arm64 and x64, on one Mac. It needs `clang` and `zig`.

Before a release:

- `npm test`, `dev/gui.mjs`, `dev/bench.sh`, `dev/fences.mjs` and `dev/self.sh`, which take about two minutes together
- `dev/fuzz.sh --minutes 5`, and `dev/halves.py --seconds 120`
- `dev/linux_tests.sh`. On x64 Linux, only some programs of `bench/` were run (2027-01-02): built on the Mac by `nomen-macos-x64` with
  `NOMEN_CC="zig cc -target x86_64-linux-musl -static"`. `linux_tests.sh x64` needs a C compiler in the machine
- `build/release/nomen-macos-x64 test --in test`, next to a copy of `build/target`. Five files don't pass under Rosetta: three of
  `commands` and `lines` (signals, tools), and `raw_syntax`, which has another `#if` arm through C
- `dev/installed.sh build/npm/nomen-lang-….tgz`, and the same with `linux`
- The README's benchmark figures (`bench/benchmark.sh`)

## 0.20

The first release of this compiler. 0.19 and before were written in TypeScript. What breaks programs is in
[UPGRADING.md](../docs/UPGRADING.md), and every difference in [RULE_CHANGES.md](./RULE_CHANGES.md).

- It runs on macOS and Linux, arm64 and x64. Not on Windows: 0.19 had no runtime that was tested there.
- On x64, programs are made through C, so that needs `clang`.
- What `--arch js` makes needs Node 25 or later, or a browser with WebAssembly Promise Integration.
- 0.19.1 stays on npm: `npm i -g nomen-lang@0.19` is the way back.
