# ent-lang

ent-lang is a small language for games and simulations, built on the entity-component-system (ECS) pattern: programs declare components (plain data), systems (loops over every entity that has certain components) and schedules (the order systems run in). The compiler owns all storage, so it picks the memory layout, merges loops and runs them on many cores with bit-identical results. It is one person's research language, with releases named by date, and it compiles through MLIR and LLVM to native code, with WebAssembly and NVIDIA GPU builds as extras.

[Repo](https://github.com/mzaks/ent-lang) · [demos](https://mzaks.github.io/ent-lang/) · 9 stars · created 2026-10-03, last push 2026-12-24 · MIT except three GPL example ports · compiler in C++ on MLIR, tools in Python · read at `b62a72a`

## How it differs from Nomen

| Area                                        | ent-lang                                                                                | Nomen                                                             |
| ------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Purpose                                     | Programs made of many similar things updated each frame                                 | General purpose                                                   |
| Where data lives                            | One arena for the "world": columns, buffers and single values, laid out at compile time | Owned by variables, on the stack or the heap                      |
| Capacity                                    | Every table has a fixed maximum; going over stops the program                           | Containers grow                                                   |
| References                                  | None that you can hold. An entity id is a number with a generation                      | `ref`, `view`, `Box<T>`, `ArenaRef<T>`, `WeakHandle<T>`           |
| Dead objects                                | Looking up a dead entity gives nothing, handled by `if let`                             | `ArenaRef` panics or can be tested; `WeakHandle.get()` gives null |
| Changing a collection while looping over it | Allowed: changes to other entities and to the set wait until the loop ends              | Rejected, or the borrow is invalidated                            |
| Parallelism                                 | `--parallel`; the same bytes on any number of threads                                   | `async { }`, tasks and channels, written by hand                  |
| Types                                       | Numbers, bools, enums, entities, short texts; flat records                              | Structs, enums with data, generics, traits, closures              |
| Errors                                      | A failed check ends the program                                                         | `T ! E`, nullables, `panic`                                       |
| Tests                                       | Unit, property, line coverage, mutation testing, a debugger                             | Unit, benchmarks, leak audit                                      |

### Memory safety by not having pointers

There is nothing to free and nothing to dangle, because a program never holds an address. Everything is in the world, whose size is fixed at build time. An id packs a slot number and a generation; destroying an entity bumps the generation, so an old id no longer matches ([compiler notes](https://github.com/mzaks/ent-lang/blob/main/docs/compiler.md)).

Two limits are documented. Generations wrap: a 32-bit id may have as few as 8 generation bits, so an id kept across that many reuses of its slot can match a new entity. And capacities are guesses the author must make.

The rest of the safety comes from C: extensions ("devices") are written in C, Rust, Mojo or Goose. They get values and columns, never the world, and the build inspects their LLVM IR to warn when a function declared pure isn't.

In Nomen terms, an ent program is a single `Arena` with everything in it, plus a loop that can't be written wrongly. That is a good fit for a simulation and no fit for a program whose objects have different shapes and lifetimes.

### The loop as the unit of consistency

The most interesting idea is in [sync-points.md](https://github.com/mzaks/ent-lang/blob/main/docs/sync-points.md). A loop over entities sees the world **as it was when the loop started**, plus its own entity's changes. What it does to other entities, and any spawn or destroy, happens when the loop ends, in a fixed order.

Three things follow. There is no iterator invalidation. Bodies can't see each other, so the compiler may split the loop across threads. And since values sent to others are combined in entity order, even floating-point sums are the same on any number of threads.

Where the order matters, `in turn by m.id` runs the bodies one after another, each seeing the last. The cost is that such a loop stays on one core.

## A taste

Adapted from the README:

```
component Position { x: f32, y: f32 }
component Speed { down: f32 }

system fall() {
  for p: mut Position, s: Speed {
    p.y += s.down * Window.dt
    if p.y > 450.0 { p.y = 0.0 }
  }
}
```

## Worth adapting

### 1. Mutation testing (medium)

**ent.** `ent mutate` changes one operator at a time (`>=` to `>`, `+` to `-`, `==` to `!=`) and runs the tests. If they still pass, no test covers that behaviour. What makes it affordable is the design: each test file is compiled **once** with every mutation in it, and an argument picks which one is active. A first run records which tests reach which mutation, so only those are repeated. It reports killed, survived, timed out and uncovered ([syntax reference, "Mutation testing"](https://github.com/mzaks/ent-lang/blob/main/docs/syntax.md)).

**Nomen today.** Nothing, and neither [BLOOD.md](BLOOD.md) nor [ULTRA.md](ULTRA.md) covers it.

**In Nomen.** `nomen mutate src/parser.nm`:

- After checking, wrap each eligible operator in the package's own code in a branch on a global set at startup. System code is left alone.
- `nomen test` already runs each file as its own process, so selecting a mutation is one environment variable.
- **Constraints complicate it.** Changing `i < n` in a guard would remove a proof that an index is safe. Mutating after the check means the program would then read out of bounds. So skip any condition the prover used, or build with the bounds checks kept, which BLOOD.md wants anyway.

It needs no language change. It would be a good judge of the tests for `core/`, and of tests written by agents, which tend to run code without checking much.

### 2. Fail a test that asserts nothing (small)

**ent.** A test that runs no assertion fails, including when the loop holding its only assertion ran zero times.

**Nomen today.** An empty `pub func test_x = (ref Tester t)` passes; I ran one.

**In Nomen.** Count the `expect` calls in `Tester`, and fail, or at least warn, at zero. Provide `t.pass()` for a test whose point is only that nothing panics. Benchmarks don't count.

### 3. Boundary cases first in property tests (small, part of BLOOD.md item 1)

**ent.** The first property trial uses every lower bound, the second every upper bound, the third zeros. Random draws come after that.

**In Nomen.** Do the same with the tape: start with all-lowest and all-highest choices, then random. It finds the common mistakes without luck.

### 4. Random numbers addressed by key (small, library)

**ent.** Its simulations don't draw from a stream. Each number is computed from what it is for: seed, person, day, purpose. The result doesn't depend on which thread asks first.

**In Nomen.** `Random` is a stream with a seed. Add a pure `Random.at(seed, a, b)` that hashes its arguments. Useful for parallel tasks, for procedural content, and for replaying one failing case.

### 5. Apply changes after the loop (small, as a pattern)

**In Nomen.** Pushing to a list while a borrow into it is live is rejected, correctly. The usual fix is a second list of changes, applied afterwards. That is ent's commit point by hand. It is worth a paragraph and an example in the docs; it doesn't need a language feature. If a parallel loop is ever added ([GOOSE.md](GOOSE.md) item 4), "read the state from the start, combine results in index order" is the rule that keeps its results repeatable.

## Not worth adapting

- **ECS as a language feature.** A `World` built with `#for` and `META` reflection could be a package. Nothing in Nomen's audience asks for it in the compiler.
- **Fixed capacities.** They pay for the static layout. Nomen's containers should keep growing.
- **Automatic fusion and layout.** They need the compiler to own all the data.
- **A pattern language for relations** (`(b)-[Inside]->(outer)`). Expressive, but a large grammar for one domain.
- **Saving the whole world as bytes.** Works because the world holds no pointers. The hash of the layout at the front of the file is a nice touch for any binary format.

## Evidence and gaps

- **Read:** README, sync-points.md in most part, sections of the syntax reference and compiler notes, three devlog posts and the first benchmark entry. I did not build or run it.
- **Determinism** is claimed for one thread, many threads, GPU and many processes. The devlog describes a script that compares runs on 1, 4, 16 and 24 threads. I read about the check but did not run it.
- **Speed.** Its September report says merged loops match hand-written C within 1%, and that threads only pay off near a million entities. A later comparison in the devlog has its own buffer loops about twice as slow as C.
- **Not there yet,** per its docs: saving texts of any length, and several relation features. The language changes between versions.
