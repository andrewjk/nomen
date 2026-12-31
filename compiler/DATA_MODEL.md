# The port's data model

The port keeps the TypeScript version's files, functions and passes. It does
**not** keep JavaScript's object model. The translated version began with every
object, array and map as an `int` handle into a global pool, plus a collector.
That matched the original's output, and builds itself (2026-12-29: 4.6 minutes
and 5.3 GB, against 4.0 minutes and 4.9 GB for the TypeScript version), but it is
no faster or smaller on a program that size, so it is being replaced. The
collector is gone; most of what is in the pools has an owner that frees it.
Without it a self-build to C takes 3.3 minutes and 6.6 GB, against 8.4 minutes and
5.6 GB for the TypeScript version (2026-12-31, same C, without `clang`). A check of `src/` takes
178 MB, down from 320.

Smaller programs, `build --release` without `clang` (2026-12-31, best of 5 to 7):

| Program       | Target  | TypeScript     | Port           |
| ------------- | ------- | -------------- | -------------- |
| hello world   | C       | 0.46 s         | 0.27 s         |
| hello world   | aarch64 | 0.51 s         | 0.29 s         |
| `json-serde`  | C       | 1.14 s, 210 MB | 0.50 s, 79 MB  |
| `json-serde`  | aarch64 | 2.83 s, 314 MB | 2.92 s, 195 MB |
| `regex-redux` | C       | 1.93 s, 244 MB | 0.80 s, 113 MB |
| `regex-redux` | aarch64 | 4.93 s, 409 MB | 5.47 s, 264 MB |

## Where each kind of data lives

| Data                                  | Owner                                                   |
| ------------------------------------- | ------------------------------------------------------- |
| AST nodes and types                   | The AST, for the whole compile. A reference is an `int` |
| A node's lists (`statements`, `args`) | The node                                                |
| Lists, maps, sets inside a function   | The variable: freed at the end of its scope             |
| Results                               | Handed over: `mv out List<int>`                         |
| Parameters                            | Borrowed; `ref` when the function changes them          |
| Small records (an entry, a range)     | A struct held by value in its variable or list          |
| Checking and building state           | One struct, passed as `ref`; saved and restored by swap |
| Names                                 | Places in one table of strings, compared as numbers     |

Nothing is reached from two owners, so nothing needs a collector.

## Why it can be done in steps

`tools/translate/ownership.mjs` groups everything a list or map flows through
(2026-12-29: 6,440 groups, 8,945 places that make one):

| The group                | Groups | Made there |
| ------------------------ | -----: | ---------: |
| stays in one function    |  4,277 |      4,311 |
| is passed or returned    |    740 |      1,211 |
| reaches a record's field |    573 |      1,214 |
| reaches a status field   |    224 |        867 |
| reaches an AST field     |     95 |        700 |
| is a module's table      |    317 |        387 |
| is held in a container   |    214 |        255 |

A group can change representation without the others. That says what is
possible, not what is worth most: groups in one function are already freed when
it returns, so they matter least for memory.

## Where the memory goes

The last count of a self-build that ran out of memory (2026-12-29):

| Kept in a pool                |      Items | Bytes each |   MB |
| ----------------------------- | ---------: | ---------: | ---: |
| AST nodes, the common part    |  3,900,000 |        144 |  590 |
| Types                         |  3,300,000 |        128 |  450 |
| Maps and sets                 |  1,500,000 |        224 |  360 |
| Values on the checker's stack |    510,000 |        400 |  210 |
| Lists of numbers and ids      | 11,600,000 |         16 |  190 |
| Small records                 |  6,700,000 |  24 to 120 | 260+ |

The parts of a node that depend on its kind, what the maps and lists hold, and
the text of the output are extra. Most of this is in use, not garbage: nearly
every item is an allocation of its own (36 million of them, 102 bytes on
average), and that is the cost to remove.

## The order

1. Ids and names in records take 4 bytes instead of 8 (`narrow.mjs`), and
   loops over an object's entries make no pair for each.
2. Maps and sets keep their few entries in shared blocks. Only a large one, or
   one with deletions, gets an index of its own.
3. Dropped: AST nodes and types stored by kind, in blocks. A container written in
   Nomen can't lend a writable element unless it is boxed, and the saving was
   about 6% of the memory.
4. Lists inside functions become owned `List`s (`own.mjs`). It groups the
   variables, parameters and results a list passes through, and leaves a group in
   the pool if it finds a use it doesn't know. Lists of numbers and text are
   done, 1,674 of 2,837 groups, and maps and sets (`Dict`), 719 of 1,488. Most
   of the rest are in a record or a global.
5. The collector is gone. What it freed now has an owner:
   - A record, list or map that nothing lasting can hold belongs to the
     declaration being compiled, and is freed after it (`kinds.mjs`,
     `regions.mjs`).
   - The checker's copies of its state belong to the function that made them,
     which has a `Clones` value (`overrides/clone_status.nm`).
   - An array that never leaves a function is freed there (`lend.mjs`).

   What none of these can prove is kept until the end. The pools stay as the
   place nodes and types live.

The compiler's own checks catch a mistake: a list used after it was handed over,
or changed while borrowed, is an error rather than wrong output. After each
step the samples must still match the TypeScript version on all three backends.

## Evidence

A tokenizer and parser written by hand first (in git at `13ffb7322`) work this way. On 144,000
lines they take 0.25 s, against 0.46 s for the TypeScript ones once warm.

That is speed only. Its nodes are not compact: ten parses held 5.9 GB, about 770
bytes a node, because every node has room for all its lists and strings. Copying
its layout would use more memory than the pools do, so step 3 must not.
