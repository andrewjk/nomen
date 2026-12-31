# The fast compiler

A second compiler for Nomen, written in Nomen. It goes from source to a signed macOS arm64 program by itself:
no C, no assembler, no linker. What it does differently is in [RULE_CHANGES.md](./RULE_CHANGES.md).

## Results

Apple M2, 16 GB, measured 2026-12-31 and 2027-01-01. The program is the port of the current compiler
(`compiler/src`), 422,000 lines.

|                       | Fast compiler | Current compiler (ported) |
| --------------------- | ------------- | ------------------------- |
| Time                  | 0.83–0.96 s   | 201 s, before `clang`     |
| Peak memory           | 131 MB        | 6.6–7.0 GB                |
| Hello world           | under 0.01 s  |                           |
| Itself (22,650 lines) | 0.04–0.05 s   |                           |

It uses one core. Go 1.26.3 building its own compiler from nothing (880,000 lines) takes 35.4 s on one core and
11.5 s on all eight. Per line on one core, that is about 25,000 lines a second for Go and 440,000 here. The two
aren't doing the same work: Go optimises more, and it caches packages, so a small edit costs it about 0.1 s.
This compiler has no cache and starts from nothing each time.

Built by itself instead of through `clang -O2`, the fast compiler takes 1.4 s for the port.

### What it was checked against

- The port built by it writes the same C and aarch64 code as the port built through `clang`, for 53 of 53 files.
- Built by itself, it makes itself again byte for byte, and the same port.
- The test programs (`dev/suite.sh`), against the current compiler:

  | Programs | Current compiler | Here                                        |
  | -------- | ---------------- | ------------------------------------------- |
  | 4,317    | runs             | the same output                             |
  | 26       | runs             | other output, nearly all from a rule change |
  | 134      | runs             | rejected (29 are only meant to be parsed)   |
  | 2,142    | rejected         | rejected (the message isn't compared)       |
  | 430      | rejected         | **accepted**                                |

  Of the 430, 120 to 150 are constraints that are checked at run time now. The rest haven't all been sorted.

- 60 unsafe programs written to break it (`dev/unsafe.sh`): it rejects 55. Of the five it accepts, four copy or keep
  what they read, and one is two tasks changing one global.

The sanitizers and the fuzzer haven't been run on it.

### Speed of the programs it makes

Time against the current compiler's C through `clang -O2` (best of 3; more than 1 is slower):

| Program       |      | Program          |      | Program    |      |
| ------------- | ---- | ---------------- | ---- | ---------- | ---- |
| pidigits      | 0.82 | merkletrees      | 1.24 | carts      | 1.56 |
| edigits       | 0.92 | fannkuch         | 1.28 | components | 1.64 |
| spectral-norm | 1.03 | nsieve           | 1.30 | nbody      | 1.65 |
| regex-redux   | 1.05 | json-serde       | 1.39 | fibonacci  | 1.69 |
| knucleotide   | 1.14 | lru              | 1.40 | orders     | 1.73 |
| wordcount     | 1.14 | json-serde-typed | 1.48 | particles  | 2.17 |
| binarytrees   | 1.16 |                  |      | loops      | 3.75 |
|               |      |                  |      | mandelbrot | 4.91 |

`clang` uses vector instructions in the last two. So this suits development builds; releases are better through
`clang`.

## How it works

1. Read every file into tokens, and index the names at the top.
2. Start at `main`. For each function: parse, check and generate it, then empty the buffers. A call puts the
   function it needs in a queue. A generic function is parsed again for each set of types.
3. Place the functions, patch the calls, write the file.

Only signatures are kept. One pass over the tokens finds which functions change which globals.

## Use

It needs the port first (`compiler/tools/dev/build.sh`).

- `library.sh`, then `build.sh`: build it, to `build/nomenf`
- `build/nomenf target x.nm -o x`: compile a program. `--times` shows where the time goes, and `--names` keeps names
  for crash reports.

In `dev/`:

- `self.sh`: does it make itself, and the port?
- `port.sh`: compile the port. `pcmp.sh LIST [aarch64]`: does that port write the same code?
- `suite.sh [filter]`: the test programs. `truth.sh` first writes what the current compiler makes of them.
  `compiler/tools/dev/test_programs.mjs` makes the programs. `worse.sh` lists what broke since `suite.keep`.
- `bench.sh try`, `speed.sh`: output and speed of the programs in `bench/`
- `unsafe.sh`: the unsafe programs
