# The fast compiler

A second compiler for Nomen, written in Nomen. It goes from source to a signed macOS arm64 program by itself:
no C, no assembler, no linker. What it does differently is in [RULE_CHANGES.md](./RULE_CHANGES.md).

Every constraint is proven while compiling, as in the current compiler. One that can't be proven is an error; nothing
is left to a check at run time.

## Results

Apple M2, 16 GB, measured 2027-01-01. The program is the port of the current compiler (`compiler/src`), 422,000 lines.

|                       | Fast compiler | With `--release` | Current compiler (ported) |
| --------------------- | ------------- | ---------------- | ------------------------- |
| Time                  | 1.10–1.12 s   | 3.35 s           | 201 s, before `clang`     |
| Peak memory           | 140 MB        | 220 MB           | 6.6–7.0 GB                |
| Itself (38,500 lines) | 0.10 s        |                  |                           |

It uses one core. Go 1.26.3 building its own compiler from nothing (880,000 lines) takes 35.4 s on one core and
11.5 s on all eight. Per line on one core, that is about 25,000 lines a second for Go and 380,000 here. The two
aren't doing the same work: Go caches packages, so a small edit costs it about 0.1 s. This compiler has no cache and
starts from nothing each time.

Built by itself (`--release`) instead of through `clang -O2`, the fast compiler takes 1.2 s for the port.

### Speed of the programs it makes

Time against the current compiler's C through `clang -O2` (best of 3; more than 1 is slower). The mean is 1.09 with
`--release`.

| Program       | `--release` | Default | Program          | `--release` | Default |
| ------------- | ----------- | ------- | ---------------- | ----------- | ------- |
| pidigits      | 0.85        | 0.83    | lru              | 1.10        | 1.34    |
| edigits       | 0.89        | 0.92    | binarytrees      | 1.14        | 1.13    |
| orders        | 0.91        | 0.97    | merkletrees      | 1.14        | 1.15    |
| wordcount     | 0.96        | 1.01    | json-serde       | 1.17        | 1.33    |
| knucleotide   | 0.97        | 1.08    | components       | 1.18        | 1.21    |
| spectral-norm | 1.00        | 1.00    | mandelbrot       | 1.23        | 1.25    |
| fannkuch      | 1.01        | 1.01    | fibonacci        | 1.26        | 1.26    |
| loops         | 1.01        | 1.02    | json-serde-typed | 1.28        | 1.45    |
| regex-redux   | 1.03        | 1.03    | carts            | 1.34        | 1.44    |
| nsieve        | 1.08        | 1.10    | nbody            | 1.38        | 1.54    |
| particles     | 1.08        | 1.20    |                  |             |         |

`nbody` is behind because `clang` puts unrelated sums in one vector instruction, and this doesn't.

### What it was checked against

- The port built by it writes the same code as the port built through `clang`: C for 205 of 205 files, aarch64 for
  53 of 53.
- Built by itself, it makes itself again byte for byte, and the same port, with and without `--release`.
- The test programs (`dev/suite.sh`), against the current compiler:

  | Programs | Current compiler | Here                                       |
  | -------- | ---------------- | ------------------------------------------ |
  | 4,379    | runs             | the same output                            |
  | 15       | runs             | other output, nearly all from rule changes |
  | 102      | runs             | rejected (29 have code outside a function) |
  | 2,507    | rejected         | rejected (the message isn't compared)      |
  | 70       | rejected         | **accepted**                               |

  The reasons for the 70 and the 102 are in [RULE_CHANGES.md](./RULE_CHANGES.md).

- The 2,364 programs that only the tests' own checks use (`dev/capture.py`): the same verdict for 2,166. Of the others,
  101 are rejected here and 97 accepted.
- `dev/guard.py`: the 4,432 programs that run here, and those 96, under guard malloc: no use of freed memory. (Races between
  tasks aren't looked for.)
- 726 programs written to break it (`dev/unsafe.sh`): it rejects 724. Of the other two, one keeps what it
  reads, and one is two tasks changing one global.
- Warnings: 8,409 over those programs match the current compiler's. Following 7,235 of the suggestions (in 2,982
  programs) leaves every program compiling, and those that lose a `.copy()` print the same.
- 161 small programs that once went wrong (`dev/right.sh`): all print what they should.
- `dev/fuzz.sh`: a minute at a time, about 37,000 functions with guarded reads each: no wrong proof.

## How it works

1. Read every file into tokens, and index the names at the top.
2. Start at `main`. For each function: parse, check, prove and generate it, then empty the buffers. A call puts the
   function it needs in a queue. A generic function is parsed again for each set of types.
3. Place the functions, patch the calls, write the file.

Only signatures are kept. One pass over the tokens finds which functions change which globals.

## Use

It needs the port first (`compiler/tools/dev/build.sh`).

- `library.sh`, then `build.sh`: build it, to `build/nomenf`
- `dev/library.py`: what of the library can't be shown to be right, against `library/unproven.txt` (`library.sh` runs it);
  `dev/shown.py edit`, change `build/shown`, then `dev/shown.py save`: give the library constraints of its own
- `build/nomenf target x.nm -o x`: compile a program. `--release` takes about 3.5 times as long and makes faster
  programs. `--times` shows where the time goes, and `--names` keeps names for crash reports.

In `dev/`:

- `self.sh`: does it make itself, and the port?
- `port.sh`: compile the port. `pcmp.sh LIST [aarch64]`: does that port write the same code?
- `suite.sh [filter]`: the test programs. `truth.sh` first writes what the current compiler makes of them.
  `compiler/tools/dev/test_programs.mjs` makes the programs. `worse.sh` lists what broke since `suite.keep`.
- `bench.sh try`, `speed.sh`: output and speed of the programs in `bench/`
- `unsafe.sh`: the unsafe programs. `guard.py LIST`: programs under guard malloc. `fuzz.sh`: made-up guarded reads
- `warned.py truth|cmp`: the warnings, against the current compiler's. `advice.py`: follow every warning in every program, and see
  that it still compiles
- `unproven.sh`: what it can't prove in programs that have to compile
