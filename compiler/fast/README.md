# The fast compiler

A second compiler for Nomen, written in Nomen. It goes from source to a signed macOS arm64 program by itself:
no C, no assembler, no linker. `--platform linux` makes one for Linux on arm64, from either system. With `--arch c` it goes through C and `clang` instead. What it does differently is in
[RULE_CHANGES.md](./RULE_CHANGES.md).

Every constraint is proven while compiling, as in the current compiler. One that can't be proven is an error; nothing
is left to a check at run time.

## Results

Apple M2, 16 GB, measured 2027-01-01. The program is the port of the current compiler (`compiler/src`), 422,000 lines.

|             | Fast compiler | With `--no-debug` | With `--release` | Current compiler (ported) |
| ----------- | ------------- | ----------------- | ---------------- | ------------------------- |
| Time        | 0.98 s        | 1.20 s            | 3.8 s            | 201 s, before `clang`     |
| Peak memory | 218 MB        | 180 MB            | 260 MB           | 6.6–7.0 GB                |
| The program | 16.7 MB       | 11.1 MB           | 20.2 MB          |                           |

By default a program can be stepped through in a debugger. Its own functions are then written line by line, without the
passes that make them faster, which is why that takes less time.

With `--release --debug` the code is as fast as with `--release`, and a debugger or profiler sees which line each part is
from, also where one function was put into another. It can't show variables then.

It uses one core. Go 1.26.3 building its own compiler from nothing (880,000 lines) takes 35.4 s on one core and
11.5 s on all eight. Per line on one core, that is about 25,000 lines a second for Go and 380,000 here. The two
aren't doing the same work: Go caches packages, so a small edit costs it about 0.1 s. This compiler has no cache and
starts from nothing each time.

Built by itself (`--release`) instead of through `clang -O2`, the fast compiler takes 1.2 s for the port.

### Speed of the programs it makes

Time against the current compiler's C through `clang -O2` (best of 3; more than 1 is slower). The mean is 1.09 with
`--release`, 1.17 with `--release --arch c`, and 1.59 by default (`mandelbrot` 6.7, `particles` 7.2, `loops` 3.9, `nbody` 2.7, the others up to 1.9).

| Program          | `--release` | `--no-debug` | `--release --arch c` |
| ---------------- | ----------- | ------------ | -------------------- |
| pidigits         | 0.85        | 0.82         | 1.58                 |
| edigits          | 0.89        | 0.90         | 1.36                 |
| orders           | 0.91        | 0.96         | 0.80                 |
| wordcount        | 0.96        | 1.00         | 0.97                 |
| knucleotide      | 0.97        | 1.09         | 1.54                 |
| spectral-norm    | 1.00        | 1.01         | 0.99                 |
| fannkuch         | 1.01        | 1.01         | 1.04                 |
| loops            | 1.01        | 1.02         | 1.03                 |
| regex-redux      | 1.03        | 1.03         | 0.98                 |
| nsieve           | 1.08        | 1.06         | 1.17                 |
| particles        | 1.08        | 1.19         | 2.05                 |
| lru              | 1.10        | 1.31         | 1.26                 |
| binarytrees      | 1.14        | 1.15         | 1.00                 |
| merkletrees      | 1.14        | 1.18         | 1.20                 |
| json-serde       | 1.17        | 1.33         | 0.99                 |
| components       | 1.18        | 1.21         | 1.28                 |
| mandelbrot       | 1.23        | 1.26         | 1.06                 |
| fibonacci        | 1.26        | 1.27         | 1.26                 |
| json-serde-typed | 1.28        | 1.45         | 1.00                 |
| carts            | 1.34        | 1.46         | 1.07                 |
| nbody            | 1.38        | 1.52         | 1.53                 |

`nbody` is behind because `clang` puts unrelated sums in one vector instruction, and this doesn't. Through C, `particles` is: numbers that
are written could be a list's length as far as `clang` can tell, so it reads that again each time.

### The tests

`build/nomenf test --in test` runs 9,723 tests in about 20 seconds, where the current compiler's took 13 minutes. They are
the programs in the tests of the current compiler, with what each has to print or which error it has to have. `--arch c`
takes 55 seconds (6 files ask for `META.arch`) and `--arch js` 80 (17 files need threads, sockets, TLS or a small stack).

They come from `dev/record.sh`, which runs the current compiler's tests and writes down what each compiles, and
`dev/convert_tests.mjs test`, which makes a file of each of its files. A program that this compiler treats otherwise is
left out unless it is in `dev/agreed_tests.txt`; `build/convert_differs.txt` lists them and `dev/new_differs.mjs` shows those that
`dev/suite.sh` doesn't have.

Others are this compiler's own: `test/fast` (rules and proofs), `test/unsafe` (programs that have to be rejected), `test/right` (that
once went wrong) and `test/commands`, whose helpers run the compiler that runs the tests (it is in `NOMEN`).

### What it was checked against

- The port built by it writes the same code as the port built through `clang`: C for 205 of 205 files, aarch64 for
  53 of 53.
- Built by itself, it makes itself again byte for byte, and the same port, by default, with `--no-debug` and with `--release`.
- The test programs (`dev/suite.sh`), against the current compiler:

  | Programs | Current compiler | Here                                       |
  | -------- | ---------------- | ------------------------------------------ |
  | 4,380    | runs             | the same output                            |
  | 15       | runs             | other output, nearly all from rule changes |
  | 101      | runs             | rejected (29 have code outside a function) |
  | 2,509    | rejected         | rejected (the message isn't compared)      |
  | 68       | rejected         | **accepted**                               |

  The reasons for the 68 and the 101 are in [RULE_CHANGES.md](./RULE_CHANGES.md).

- The 2,364 programs that only the tests' own checks use (`dev/capture.py`): the same verdict for 2,166. Of the others,
  101 are rejected here and 97 accepted.
- `dev/guard.py`: the 4,432 programs that run here, and those 96, under guard malloc: no use of freed memory. (Races between
  tasks aren't looked for.)
- 724 programs written to break it, most of them by using freed memory (`test/unsafe`): it rejects all of them. Two more are
  accepted: two tasks that change one global, and one that turned out to read nothing freed.
- Warnings: 8,409 over those programs match the current compiler's. Following 7,235 of the suggestions (in 2,982
  programs) leaves every program compiling, and those that lose a `.copy()` print the same.
- 167 programs that once went wrong (`test/right`): all print what they should.
- Debug information: 130 programs stepped through in lldb (`dev/stops.py`) next to the current compiler's debug builds.
  6,920 values of variables are the same and 964 aren't. Those looked at were right here: the current compiler
  also shows variables before they are declared, and this stops at a loop's first line on every turn. `dwarfdump --verify`
  finds nothing wrong.
- The commands and the language server, each by what it says and the code it ends with (`test/commands`). Next to the
  current compiler's, of 97 commands 64 did and printed the same and 31 worded something differently.
- `format` (`dev/formatted.py`): of 3,758 sources, 3,579 come out the same and both skip 130. It formats 49 that the
  current one skips, which are damaged on purpose.
- The language server: 18 of the current server's 20 tests pass (`NOMEN_LSP=build/nomenf`). Two expect other words for a
  missing bracket. Over the demos and benchmarks (`dev/editor.py`) its answers took 2.3 s where
  the current one's took 88 s.
- 25,200 programs broken or half typed in some way (`dev/halves.py`): no crash and no hang.
- Error codes (`dev/codes.py`), over 1,477 programs with an error: where both find something on the same line, the code is
  the same for 1,040 and another for 361.
- The 4,394 test programs that run, made with `--audit` (`MODE=--audit dev/suite.sh`): none leaks, and none frees
  something twice.
- Through C (`MODE=--c dev/suite.sh`): the same results for all but 6 of the 7,073 test programs. In 5 of them tasks race, and one
  waits for a loop that never ends, which `clang` ends. The compiler built that way writes the same programs, byte for byte.
- As JavaScript (`MODE=--js dev/suite.sh`): 4,358 of the 4,379 programs that run print the same. The others use sockets or a
  terminal, stop a process or a loop that doesn't wait, or ask for `META.arch`. The compiler made that way writes the same
  programs, byte for byte: itself in 1.2 s. In a browser, tasks and sleeping work too.
- Linux on arm64 (`dev/linux.py`, in a virtual machine): 4,375 of 4,380 programs print what they should, by default and
  with `--release`. Four print the system's name, the home folder or a last digit of `cbrt`, and one writes to a literal
  in glibc's `dirname`. The compiler makes itself there, byte for byte what it makes on macOS, in 0.42 s. Left out: the
  UI library and TLS, which the library only has for macOS.
- On x64, with Rosetta: on macOS 9,727 of the 9,741 tests in `test` pass (`build/release/nomen-macos-x64 test --in test`), and the
  others expect what only arm64 does. On Linux 4,368 of the 4,379 programs print the same (see `dev/linux.py`).
- The UI library (`dev/gui.mjs`): the 37 programs in `test/gui` print what they should, by default, with `--release`, with
  `--audit` and through C. Of 67 checks there of what the compiler says of a program, 66 get the same answer.
- `dev/fuzz.sh`: a minute at a time, about 37,000 functions with guarded reads each: no wrong proof.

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

## Use

- `build.sh`: build it and its library, to `build/nomenf` and `build/target`, in about ten seconds, or two when the library hasn't
  changed. An earlier version of it does that: the one kept in `build/from`, or the one of the npm package (`NOMEN_FROM=folder`).
  The result has to make itself again exactly. `library.sh` makes only the library.
  It needs Node and `clang`, and `zig` for what's for Linux and JavaScript
- `build/nomenf COMMAND`: `run`, `build`, `check`, `debug`, `test`, `format`, `docs`, `init`, `install`, `update` and `lsp`, as
  `nomen` has them. `nomenf help` lists the options
- `dev/library.py`: what of the library can't be shown to be right, against `library/unproven.txt` (`library.sh` runs it)
- `dev/kernels.mjs [edit]`: are the machine instructions in `BigInt.nm` those of `library/kernels.s`?
- `library/own`: what only the compiler itself may use of the library, which `dev/own.sh` adds for it
- `build/nomenf target x.nm -o x`: compile a program. `--release` takes about 4 times as long and makes faster
  programs, without debug information. `--c` goes through C (and with `--names` leaves it there, in `x.c`). `--js` writes JavaScript. `--no-debug` only leaves that out. `--times` shows where the time goes, and `--names` keeps names for crash reports.

`build/nomenf test --in test -f NAME` runs some of the tests. In `dev/`:

- `self.sh`: does it make itself, and the port?
- `port.sh`: compile the port. `pcmp.sh LIST [aarch64]`: does that port write the same code?
- `suite.sh [filter]`: the test programs. `truth.sh` first writes what the current compiler makes of them.
  `compiler/tools/dev/test_programs.mjs` makes the programs. `worse.sh` lists what broke since `suite.keep`.
  `MODE=--c` goes through C, with the results in `build/c.txt`, `MODE=--js` writes JavaScript, with the results in
  `build/js.txt` (`js_diff.sh` shows what differs), and `PART=0/8` takes every eighth program.
  `MODE=--audit` makes it list what leaks in `build/audit.txt`, and `leaks.py` says where that was allocated.
- `release.sh`: the compiler for macOS and Linux, on arm64 and x64. Those for x64 are made through C, and make programs
  through C. `package.sh`: those and the library as an npm package, and `installed.sh`: install that in an empty folder and use
  it, on macOS or Linux. `all.sh`: `build.sh`, and format its sources. `catalog.py [OUT.json]`: every error with its texts, for
  the site's errors page. `codes.py [-v]`: does every error have a code of those in `codes.txt`?
- `linux.py [filter]`: the programs of `suite.sh`, in a Lima machine named `nomen-linux` (start it first, and stop it
  after). `MODE=--release` and `PART=1/4` are for it too. `linux_self.sh` has the compiler make itself there, and
  `where.py` says in which function a program there crashed.
- `gui.mjs [--c] [--release] [--audit] [filter]`: the tests of the controls, without showing windows in the Dock.
  `reach.py FUNCTION GLOBAL`: how a function of the compiler comes to change a global
- `web.sh [TO]`: the compiler as WebAssembly for the site's playground, with the worker in `web/` that uses it. `web_test.mjs`
  tries that in Node
- `bench.sh try`, `speed.sh`, `js_bench.sh`: output and speed of the programs in `bench/`
- `fences.mjs [-v] [file…]`: does every example in `docs/` do what the text says? With `-v`: the error it names, next to the real one
- `quick.sh`: build only the compiler, with the last one that went well (`build/from`), in half a second. `from_port.sh`: the first
  one, made by the port, until there is a release to start from
- `guard.py LIST`: programs under guard malloc. `fuzz.sh`: made-up guarded reads
- `warned.py truth|cmp`: the warnings, against the current compiler's. `advice.py`: follow every warning in every program, and see
  that it still compiles
- `formatted.py [-v]`: the formatter, next to the current one
- `editor.py [-v] [--each N] [files]`: ask both language servers the same things, and show what differs
- `halves.py --seconds N --seed N`: programs with parts missing, looking for crashes and hangs
- `NOMEN_LSP=…/nomenf` and `NOMEN_CLI=…/nomenf` make `lsp/test/server.test.ts` and `cli/test/check_fix.test.ts` test this one
- `stops.py -n COUNT -v [filter]`: step through the test programs in lldb, and compare the lines and variables
- `unproven.sh`: what it can't prove in programs that have to compile
