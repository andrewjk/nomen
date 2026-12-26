# MAGE (Machine Genetics)

MAGE is a research prototype of a language meant to be written by AI agents. It has a Rust-like expression syntax with short sigils (`+f` for `pub fn`), side effects declared in signatures, and a separate notation for declaring neural networks. General programs run in a tree-walking evaluator; networks are lowered to a compact binary format and run on the CPU or on NVIDIA GPUs. There is no native code generation for ordinary programs. The repository also holds a build engine, a model-succession tool and an experiment harness that are not part of the language. The audience is the project itself.

Repo: [nervosys/MachineGenetics](https://github.com/nervosys/MachineGenetics) | 0 stars | created 2026-03-16, last commit 2026-11-21 | Apache-2.0 | written in Rust | read at `11391c4`

## Built, partly built, or only described

The README and the specification describe much more than exists. The project's own [HANDOFF.md](https://github.com/nervosys/MachineGenetics/blob/11391c4/HANDOFF.md) and [DOCS.md](https://github.com/nervosys/MachineGenetics/blob/11391c4/DOCS.md) are frank about which is which, and this table follows them.

| Feature                                                | State                                                                                                                                                                               |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Parser, type checker, evaluator                        | Built. On its own 99-task set, 99 parse, 80 type-check and 63 pass their tests ([ACCEPTANCE.md](https://github.com/nervosys/MachineGenetics/blob/11391c4/benchmarks/ACCEPTANCE.md)) |
| Effects in signatures, with handlers                   | Built. Checked on public functions, inferred on private ones                                                                                                                        |
| Units of measure on floats                             | Built                                                                                                                                                                               |
| Network notation, shape checks, CPU and CUDA execution | Built                                                                                                                                                                               |
| `grad` (derivatives)                                   | Built for one scalar variable; refused for tensors                                                                                                                                  |
| Repair loop (`--heal`)                                 | Built. Proposes edits, writes only with `--write`                                                                                                                                   |
| Contracts (`@req`, `@ens`)                             | Partly built. Type-checked and evaluated at run time; the static side can refute some clauses, and leaves the rest undecided                                                        |
| Ownership and borrowing                                | Partly built. A per-function pass that reports only what it is sure of, so it misses cases by design                                                                                |
| Modules                                                | Not built. `use` parses, brings nothing into scope, and warns                                                                                                                       |
| 255 safety rules                                       | Text that agents can search. No rule is run against a program                                                                                                                       |
| LLVM, WebAssembly, SPIR-V, Metal and other targets     | Designed, not built. An earlier compiler branch was removed                                                                                                                         |
| Agent and swarm coordination                           | Declarations are evaluated as a model of a policy. No agent behaviour runs                                                                                                          |

The README's scorecard ranking MAGE first is labelled there as curated judgement, made by the project. Its own measurements say MAGE source is about 4% larger than Rust in bytes on the 99 tasks.

## How it differs from Nomen

| Area            | MAGE                                                            | Nomen                                        |
| --------------- | --------------------------------------------------------------- | -------------------------------------------- |
| Execution       | Tree-walking evaluator                                          | AArch64, C, JavaScript                       |
| Memory          | Values in the evaluator are immutable; borrow check is advisory | Ownership and borrows, enforced              |
| Effects         | 19 built-in kinds after `/`: `-> str / fs, io`                  | Not in signatures (BLOOD.md item 6)          |
| Contracts       | Mostly checked at run time                                      | Proved at compile time or rejected           |
| Numbers         | Floats may carry a unit: `f64[m/s]`                             | Plain numbers; a unit needs a wrapper struct |
| Metaprogramming | Network notation built into the grammar                         | `#if`, `#for`, `META`, attributes            |
| Tooling         | Generated machine-readable description of the language          | Stable error codes, language server          |

The contrast that matters is **what the checker does when it is unsure**. MAGE's borrow checker assumes anything it can't see is fine, because its authors rate a false alarm as worse than a miss. Nomen rejects what it can't prove. Both are coherent, but only the second lets the compiler promise anything.

## A taste

Units, adapted from the rules in [units.rs](https://github.com/nervosys/MachineGenetics/blob/11391c4/prototype/src/units.rs):

```
f speed(d: f64[m], t: f64[s]) -> f64[m/s] {
    d / t        // d + t is an error: cannot add m and s
}
```

## Worth adapting

1. **Units of measure, erased at compile time (medium).** In MAGE a unit is a list of exponents over the base units. `+`, `-` and comparisons need matching units, `*` adds exponents and `/` subtracts them. A bare literal takes the unit of the other operand of `+`, `-` or a comparison, so `x + 1.0` still works. `as` adds or removes a unit. Nothing is left at run time. This suits Nomen: it is a static check with no cost, like constraints.

   It would be most useful for programs and for two places in our own library: time, where `_ms` in names such as `sleep_ms` carries the unit today, and GUI geometry. A Nomen version should let programs declare units, rather than building in the seven SI ones, and must cover `int` as well as `float`:

   ```nomen
   unit ms                              // proposed
   func sleep = (int<ms> duration) { ... }
   ```

   The spelling is open: MAGE's `f64[m]` would collide with `int[10]`, and `int<ms>` looks like a generic. It touches the type checker's arithmetic and assignment rules, generics (is `List<int<ms>>` the same specialization as `List<int>`?) and the JSON derive. The backends would see plain numbers. Start by checking demand with ULTRA.md item 5: count names ending in a unit. If only time matters, a `Duration` struct with `#op_add` and `#op_cmp` is a small library job and needs no language change.

2. **Rules for accepting an automatic fix (small to medium).** MAGE's [repair loop](https://github.com/nervosys/MachineGenetics/blob/11391c4/prototype/src/self_heal.rs) tries candidate edits on a copy and keeps one only if the number of errors falls, no signature, effect, contract or test changed, and every test that passed still passes. Nomen has quick fixes for field effects in the language server, and `nomen format` applies ownership spellings. A `nomen check --fix` that offers more, under the same acceptance rule, would help agents most. Leave out the second half of MAGE's loop, which mutates operators until a failing test passes. It finds edits that satisfy the test, not the intent.

3. **Tests that ask "did this check look at anything?" (small).** The most useful part of the repository is HANDOFF.md's list of how its own claims turned out false. Two were in the effect checker: calls through a namespace handle (`net.connect(...)`) and all method bodies were skipped, so impure code passed as pure. The clue was a summary line reading "Functions analyzed: 0". If BLOOD.md item 5 is built, its tests should start with those call forms: methods, function values, trait defaults, derived code and generic instantiations. A related test is worth having now: for each syntax node, check that some pass after the parser reads every field. Ultra's "say what wasn't checked" is the same lesson.

## Not worth adapting

- **Sigils for brevity.** MAGE measured it and found no saving against Rust. That agrees with Ultra's survey.
- **`grad` in the language.** It is correct only for pure float code, and MAGE found that 12 of its own 176 functions qualify. In Nomen a small struct of value and derivative with overloaded `#op_mul` does the same job as a library. Its rule that "I could not tell" must never be reported as "smooth" is a good one for any analysis.
- **A network notation in the grammar.** Generic structs and `META` reflection are the right tools if someone wants this.
- **Nineteen fixed effect kinds with no grouping.** It mixes access (`fs`, `net`) with project concerns (`evolve`, `promote`). BLOOD.md's plan to work effects out first still looks better.
- **Predicted cost in energy and cycles.** Described, but the README still lists it as a goal. `--trace` gives measured numbers.

## Evidence and gaps

- Read: README, DOCS.md, about a quarter of HANDOFF.md, part of ARCHITECTURE.md, DIFFERENTIABILITY.md, the effects guide, the acceptance and findings reports, status lines in MAGE_SPEC.md, and the header comments of `units.rs`, `borrowck.rs`, `contract.rs`, `verify.rs` and `self_heal.rs`, plus two examples. I did not run it.
- "Built" above means the source and the project's status documents agree. I did not check the test counts or GPU results.
- The documents disagree about details: the effects guide lists 19 effect kinds, HANDOFF.md says 17, and the README still calls some built features goals.
- The specification says it has not been reconciled with the prototype, and that the prototype wins where they differ.
