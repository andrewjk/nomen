# Mech

Mech is an array language for robots, games and other systems that react to incoming data. It is the oldest project in this group (designed from 2014, implemented from 2018) and its roots are MATLAB and Eve, a dataflow language. Values are matrices, tables, sets and records; operators apply to whole collections; a program is a set of definitions, not a list of steps. It is interpreted, with an early bytecode form, and also runs in the browser through WebAssembly. Its README calls 0.3 a beta and unfit for critical systems before 1.0.

Repo: [mech-lang/mech](https://github.com/mech-lang/mech) | Docs: [docs.mech-lang.org](https://docs.mech-lang.org) | 318 stars | created 2018-08-13, last commit on the default branch 2026-05-28 (repo pushed to 2026-12-24) | Apache-2.0 | written in Rust | read at `0bc3101`

## How it differs from Nomen

| Area           | Mech                                                                         | Nomen                                                      |
| -------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Execution      | Interpreter that builds a list of operations (the plan) and can run it again | Native code, C, JavaScript                                 |
| Memory         | Shared mutable cells inside the runtime (`Ref`)                              | Ownership and borrows                                      |
| Core data      | Matrices, tables, sets, maps, records                                        | Structs, enums, `Array`, `List`, `Map`, `Set`              |
| Loops          | Elementwise operators, logical indexing, comprehensions                      | `for`, `while`                                             |
| Shapes         | Part of the type: `<[u8]:2,3>` is a 2 by 3 matrix                            | Length facts proved by the checker; fixed-length `int[10]` |
| Patterns       | Values, tuples, enum cases, and arrays with a "rest"                         | Enum cases, literals, structs, ranges; not arrays          |
| State machines | Built-in notation, checked when started                                      | An enum and `match`; see ULTRA.md item 1                   |
| Errors         | Runtime errors from the interpreter; option types                            | `T ! E`                                                    |
| Source files   | Mechdown: prose, equations and runnable code in one file                     | Code with doc comments                                     |

**Whole collections are the unit of work.** `A + B` adds two matrices and `math/sqrt(A)` maps over one. A program rarely names an index, so there is nothing to prove in bounds. Nomen reaches the same safety from the other side, by proving each index. Mech's way is shorter for numeric work and says little about anything else.

**"Reactive" means re-running the plan.** In the interpreter, each operation keeps references to its inputs and output. [`step`](https://github.com/mech-lang/mech/blob/0bc3101/src/interpreter/src/interpreter.rs) calls every operation again, in order, as many times as asked. That is simple and works for a simulation tick. It depends on operations sharing mutable cells, which is what Nomen's ownership rules exist to prevent.

## A taste

A state machine, shortened from the [reference](https://github.com/mech-lang/mech/blob/0bc3101/docs/reference/state-machine.mec):

```
#Countdown(n<u64>) => <u64>
  ├ :Count(n<u64>)
  └ :Done(out<u64>).

#Countdown(n<u64>) -> :Count(n)
  :Count(n)
    ├ n > 0u64  -> :Count(n - 1u64)
    └ n == 0u64 -> :Done(0u64)
  :Done(out) => out.
```

The states are declared first with what each one carries, then the transitions. In Nomen the declaration is an enum with payloads, and a `match` that must cover every case does the checking at compile time. Mech checks when the machine is started: a jump to an undeclared state is an [interpreter error](https://github.com/mech-lang/mech/blob/0bc3101/src/interpreter/src/state_machines.rs).

## Worth adapting

1. **Array patterns that prove a length (medium).** Mech can match a sequence by its ends: `[a, b | tail]`, `[x]`, `[]`, `[first ... last]`. Its bubble sort is written entirely that way. Nomen can destructure an array only when the length is a compile-time constant, and `match` has no array form. Trying one gives a confusing message, `Struct int has no field 'a'` _(ran)_, which is worth fixing regardless.

   In Nomen the pattern would do more than in Mech, because a matched arm is a length fact:

   ```nomen
   func ends = (int[] xs, out int) {
   	return match xs {                        // proposed
   		case [] -> 0
   		case [only] -> only
   		case [first, .., last] -> first + last   // xs.length >= 2 holds in this arm
   	}
   }
   ```

   Each arm covers a length or a range of lengths, so exhaustiveness is the interval check in BLOOD.md item 3. Bindings follow the rules for `at`: copies for plain values, `ref out` borrows for owning elements. A named rest (`.. tail`) would be a `view`. Leave rest bindings out of a first version. It touches the parser (struct patterns also use brackets, so the matched type must decide), the fact tracker, both native backends, JavaScript and the tree-sitter grammar.

2. **A trace of transitions for the model checker (small, later).** Mech prints each step of a machine: the state, which arm was tried, whether it matched, and the next state. If `check_model` from ULTRA.md item 1 is built, its failure output should show the state after each event, not only the event names. Derived `Stringable` already gives the text.

## Not worth adapting

- **Elementwise operators on arrays.** `#op_add` on a `Matrix` struct already allows this for anyone who wants it. Built into every array, `a + b` hides an allocation and a loop, and `xs == ys` would become ambiguous. For speed, the native backends already vectorize many plain loops.
- **Built-in state machine syntax.** ULTRA.md item 1 reaches the same conclusion: enums and exhaustive `match` are enough.
- **Comprehensions and relational joins.** The shared-variable join is elegant, but it hides a nested loop or an index build. This is the LINQ question again, already decided.
- **Reactive evaluation.** It needs every value to be a shared cell. Nomen's GUI uses handlers (docs/HANDLERS.md), where the dependency is visible.
- **Programs as documents.** A good fit for teaching and notebooks, less so for a systems language. The part that matters, checking that examples compile, Nomen does for SPEC.md and README.md.

## Evidence and gaps

- Read: README, the reference pages for state machines, kinds, tables, comprehensions and broadcasting, parts of the match and pattern pages, the [roadmap](https://github.com/mech-lang/mech/blob/0bc3101/docs/design/ROADMAP.mec), part of the design notes, the start of the Kalman filter example, and parts of the interpreter and its tests. I did not run it.
- The roadmap grades its own features. Units with dimension checking, automatic differentiation and time-travel debugging are "proof of concept". State machines, functions, comprehensions, capabilities and distributed programs are "alpha". Units, differentiation and a capability system are also ticked for the older 0.1 versions, which were a different implementation.
- MAGE.md covers units of measure, where a working version could be read.
- The default branch has had no commit since May, although other branches are active. I read only the default branch.
- `Ref` as a shared mutable cell is inferred from how the interpreter borrows values, not from a memory document. I found none.
