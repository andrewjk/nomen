# The compiler

The Nomen compiler, written in Nomen. It goes from source to a signed program for macOS or Linux on arm64 by itself: no C, no
assembler, no linker. With `--arch c` (always so on x64) it goes through C and `clang`, and with `--arch js` it makes a
JavaScript module.

Every constraint is proven while compiling. One that can't be proven is an error; nothing is left to a check at run time.

## Use

```bash
npm run build                    # build/nomen, and its library in build/target
compiler/build/nomen run --in x.nm
npm test                         # every test
npm test -- -f list              # those with `list` in the name of their file
```

`build.sh` needs Node and `clang`, and `zig` for what's for Linux and JavaScript. It starts from an earlier version of the
compiler: the one it made last time, the one of the npm package (`NOMEN_FROM=folder`), or else the one in `first.mjs.br`, which
is the compiler as WebAssembly. The result has to make itself again exactly. It takes about ten seconds, or two when the library
hasn't changed. While you work on the compiler, `dev/quick.sh` builds only that, in half a second.

`build/nomen help` lists the commands. There is also a form for trying things, from `build/`:
`./nomen target x.nm -o x`, with `--release`, `--no-debug`, `--c` (and with `--names` it leaves the C there, in `x.c`), `--js` or
`--linux`. `--times` shows where the time goes. For the compiler itself it is `./nomen own ../src/main.nm`, as that may use more
of the library (`library/own`).

## What is where

| Folder         | What it has                                                                            |
| -------------- | -------------------------------------------------------------------------------------- |
| `src`          | The compiler                                                                           |
| `../core`      | The library, in Nomen                                                                  |
| `library`      | What of the library is in C or assembly, and how it is made (`library.sh`)             |
| `test`         | The tests (below)                                                                      |
| `gui`          | Programs with controls, and what each has to print (`dev/gui.mjs`)                     |
| `npm`          | The npm package, which `dev/package.sh` fills                                          |
| `web`          | The worker that compiles in a page, for the site's playground (`dev/web.sh`)           |
| `dev`          | Scripts, below                                                                         |
| `codes.txt`    | The code of every error and warning. Once released, one is never renamed or used again |
| `first.mjs.br` | The compiler that the first build starts from, made by `dev/first.sh`                  |

[RULE_CHANGES.md](./RULE_CHANGES.md) has what differs from 0.19, and [GOTCHAS.md](./GOTCHAS.md) what is easy to get wrong when
writing Nomen.

## The tests

`build/nomen test --in test` runs 9,800 tests in about half a minute. Most are programs, with what each has to print or which
error it has to have. `--arch c` takes a minute (6 files ask for `META.arch`) and `--arch js` a minute and a half (17 files need
threads, sockets, TLS or a small stack).

`test/fast` has rules and proofs, `test/unsafe` programs that have to be rejected, `test/right` what once went wrong, and
`test/commands` what the commands and the language server do. Its helpers run the compiler that runs the tests (it is in `NOMEN`).

In `dev/`:

| Script                                | What it does                                                                                                                |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `test.sh`                             | Every test, with those of the tree-sitter grammar and the site (`npm test`)                                                 |
| `all.sh`, `quick.sh`                  | Build and format the sources; build only the compiler                                                                       |
| `self.sh`                             | Does it make itself again? `MODE=--c` or `MODE=` for the other ways                                                         |
| `fuzz.sh`                             | Made-up guarded reads, looking for a wrong proof                                                                            |
| `halves.py --seconds N --seed N`      | Programs with parts missing, looking for crashes and hangs                                                                  |
| `guard.py LIST`                       | Programs under guard malloc, looking for freed memory that is used                                                          |
| `gui.mjs [--c] [--release] [--audit]` | The programs in `gui`, without showing windows in the Dock                                                                  |
| `bench.sh [filter]`                   | Do the programs in `bench/` print the same however they are compiled?                                                       |
| `fences.mjs [-v] [file…]`             | Does every example in the documents do what the text says?                                                                  |
| `codes.py`                            | Does every error have a code of those in `codes.txt`?                                                                       |
| `catalog.py [OUT.json]`               | Every error with its texts, for the site's errors page                                                                      |
| `library.py`                          | What of the library can't be shown to be right, against `library/unproven.txt`                                              |
| `kernels.mjs [edit]`                  | Are the instructions in `BigInt.nm` those of `library/kernels.s`?                                                           |
| `linux_tests.sh [x64]`                | The tests on Linux, in a Lima machine named `nomen-linux` (start and stop it); `not_on_linux.txt` has those that can't pass |
| `linux_self.sh`                       | The compiler makes itself on Linux                                                                                          |
| `release.sh`, `package.sh`            | The compiler for macOS and Linux, on arm64 and x64; those as an npm package                                                 |
| `installed.sh FILE [linux]`           | Install that package in an empty folder and use it                                                                          |
| `web.sh [TO]`, `web_test.mjs`         | The compiler for a page; try that in Node                                                                                   |
| `dis.sh`, `where.sh`, `where.py`      | A function's instructions; in which function a program crashed                                                              |
| `reach.py FUNCTION GLOBAL`            | How a function of the compiler comes to change a global                                                                     |

## How it works

1. Read every file into tokens, and index the names at the top.
2. Start at `main`. For each function: parse, check, prove and generate it, then empty the buffers. A call puts the
   function it needs in a queue. A generic function is parsed again for each set of types.
3. Place the functions, patch the calls, write the file.

For `--arch c` (`src/cwrite.nm`) the second step stops before registers are given out. The same instructions are written as
C, one statement each, so what is checked, copied and freed is the same for both targets. The passes that make a
function faster are left out, and `clang` does that. The library's runtime is an object that `library.sh` makes.

For `--arch js` (`src/wasm.nm`) the same instructions become WebAssembly, in one `.mjs` file with what it needs around it. So
whole numbers, text, memory and what is freed are the same as in a native program. `library/runtime_js.c` has the memory,
files as C has them, and tasks, and `library.sh` compiles it with `zig` (without `zig` there is no JavaScript target).
`library/runtime_js.mjs` has what only JavaScript can do. Tasks take turns, and one that waits is suspended, which needs
WebAssembly with Promise Integration: Node 25 or later, or a recent browser. In a page, the module's `ended` is a promise of
the exit code, and `globalThis.__nomen_write(fd, bytes)` gets what is printed, if it is there.

The library's C (TLS, public keys and everything the controls do) is compiled once, by `library.sh`. A program that uses
controls gets that code copied in, and the system loads AppKit for it. `.on_click(…)` and the like (`src/handlers.nm`) are
rewritten as tokens before anything is checked: a field and a method for each, and a `handle_events` that calls them.

The language server starts a process for each version of a file that is asked about. It checks the program, keeps what every
name is, and answers until the file changes. `check --fix` checks in processes of their own too.

Only signatures are kept. One pass over the tokens finds which functions change which globals.

## Speed

Apple M2, 16 GB, measured 2027-01-01 with a program of 422,000 lines:

|             | By default | `--no-debug` | `--release` |
| ----------- | ---------- | ------------ | ----------- |
| Time        | 0.98 s     | 1.20 s       | 3.8 s       |
| Peak memory | 218 MB     | 180 MB       | 260 MB      |
| The program | 16.7 MB    | 11.1 MB      | 20.2 MB     |

By default a program can be stepped through in a debugger. Its own functions are then written line by line, without the
passes that make them faster, which is why that takes less time. With `--release --debug` the code is as fast as with
`--release`, and a debugger or profiler sees which line each part is from, but can't show variables.

It uses one core, and has no cache: it starts from nothing each time. Go 1.26.3 building its own compiler from nothing (880,000
lines) takes 35.4 s on one core and 11.5 s on all eight.

The programs it makes with `--release` take 1.09 times as long as 0.19's did through `clang -O2`, on average over those in
`bench/`: from 0.85 (pidigits) to 1.38 (nbody, where `clang` puts unrelated sums in one vector instruction).
[bench/README.md](../bench/README.md) compares them with other languages.
