# A fast compiler: plan

**Built, in [`fast/`](./fast/README.md): the port compiles in under 1 s and 131 MB.** This is the plan as it was
written before. It went another way in three places: no intermediate form (each function goes straight to machine
code), no C step, and no workers or cache, as one core was enough.

The port of the TypeScript compiler is what it is checked against. The target, on one core of an M-series Mac, is the port's own source (422,000 lines, 15 MB) in under
10 s and under 1 GB without optimising, and an edit to one function in well under a second.

## Where the time and memory go now

- The port builds itself to C in 201 s and 7.0 GB (497 s and 6.6 GB in TypeScript), before `clang`.
- Half the port (211,000 lines, 9.5 MB) holds 3.7 GB once checked: about 390 bytes for each byte of source. That is
  5.5 million nodes, 6.5 million types and 24 million text lists, all kept to the end.
- Checking takes the nodes from 1.1 to 4.2 million and the types from 0.9 to 5.2 million: each use of a generic is a
  copy of its tree, checked again. 12,900 functions in the source (and the library's) become 46,000.
- An aarch64 build writes assembly as text, then goes over all of it about 100 times.

## What stands in the way: signatures don't say everything

These are read from the bodies of the functions a call can reach. (Whether a returned string is owned was listed
here too, but the signature does say that.)

| Fact                                                      | Where                                                                  |
| --------------------------------------------------------- | ---------------------------------------------------------------------- |
| Globals written, locks taken, `view` fields read          | `check/utils/callee_effects.ts`                                        |
| Whether a call may wait                                   | `check/utils/library_waits.ts`                                         |
| String fields written through `ref` parameters and `self` | `build_common/scan_ref_string_writes.ts`, `scan_self_string_writes.ts` |
| Whether a `mv` parameter is consumed                      | `build_common/scan_moved_param_consumed.ts`                            |

Each has to become one of: a rule with one answer for every function (a returned `string` is always owned, a `mv`
parameter is always the callee's to destroy), something the signature says, or a small summary kept with the
signature. A summary needs the bodies of what a function calls to be done first, and a group of functions that call
each other to be done together. The first two don't, so they are better wherever they cost little.

## The shape

1. **Read** every reachable file into compact tokens, and index the top-level names. No bodies are parsed.
2. **Signatures and layouts**, each worked out when first asked for, and kept.
3. **One function at a time**, from `main`: parse, check and lower it in one walk to a typed, flat IR. Its tree lives
   in a buffer that is emptied for the next one. A call asks for the callee's signature and puts its body in the
   queue (it doesn't recurse into it).
4. **Generate** machine code from the IR of that function, then drop the IR. Workers can do this step.
5. **Write**: a writer places finished functions and patches calls. Diagnostics are sorted by position at the end.

Things to keep: types interned once and compared by number; names as numbers; a generic's body checked once, and
lowered per distinct layout; the IR of small functions, for inlining; hashes of signatures and bodies, so a later
build redoes only what changed.

## Stages, each measured before the next

0. Measure on a fixed set (hello world, a demo, the port). Record time, peak memory and bytes per line.
1. Settle the table above. Language changes come first, since both compilers can have them.
2. Intern types and make nodes smaller. Stop copying a generic's tree.
3. Check a body, generate C for it, and drop it. C first: it needs no new backend, so it tests the shape.
4. The aarch64 backend on the IR of one function, in place of passes over text, then its own encoder and linker.
5. Workers, then a cache by hash.

Stop after stage 3 if the numbers don't move: that would mean the shape isn't the problem.
