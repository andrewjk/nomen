# Alien

Alien ("Agent Language: Immutable, Effect-safe, Native") is a pure, garbage-collected language written as Lisp-style S-expressions, meant to be written by agents and reviewed by people through generated views in other syntaxes. Functions carry contracts that a built-in checker, or the Lean 4 theorem prover, tries to prove. It compiles itself to native code for Linux, macOS, iOS, Android, Windows and WebAssembly without an external assembler. Around the language sit a database, a web framework, a machine-learning stack, an operating system and a browser, all in one repository that went public three weeks ago.

Repo: <https://github.com/alienlang/alien> | Site: <https://alienlang.github.io/alien/> | 275 stars, created 2026-12-02, last commit 2026-12-24 | Apache-2.0 | Written in Alien (GitHub labels it Common Lisp) | Read at `ff42632`

## How it differs from Nomen

| Area                    | Alien                                                                                                | Nomen                                                              |
| ----------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Syntax                  | S-expressions; an optional brace syntax, "Alien-H"; read-only views in ten languages                 | One syntax                                                         |
| Memory                  | Garbage collector and immutable values; `!T` marks a container used once, so updates happen in place | Ownership, freed at a known point                                  |
| Low-level code          | A separate no-GC dialect, Alien-S, whose callers must pass valid memory                              | `unsafe` and `#raw`, System library only                           |
| Types                   | Optional by default, full with `--strict-types`                                                      | Always full                                                        |
| Contracts on parameters | Proved, or checked at run time in a debug mode                                                       | Proved at every call                                               |
| Contracts on results    | **Proved against the body**                                                                          | **Written the same way, but not checked against the body** (below) |
| Termination             | `(decreases …)`, proved                                                                              | Not checked                                                        |
| Effects                 | Tags on each function (`!io`, `!fs-ro`, `!net`, `!ffi`), passed up to every caller                   | Not in signatures                                                  |
| Errors                  | `Option` / `Result`, plus `!try` around code that may trap                                           | `T ! E`, `!`, `!!`, `try / catch`                                  |
| Concurrency             | Actors, futures, pure parallel map                                                                   | `async { }`, coroutines, threads, `Channel`, `Locked`              |
| Diagnostics             | `--json` on every command, but the documented fields have no line number                             | Text with position, stable code and link                           |

**Immutability is what makes the proofs cheap.** With no mutation, a function translates directly into Lean and there is no aliasing to describe. Nomen has mutation, so it can't copy the method. It can copy the contract, because Nomen already has the syntax and most of the machinery.

**"Verified" has stated limits.** The [verification guide](https://github.com/alienlang/alien/blob/main/docs/verification-and-security.md) says a proof means "if the program returns a value, it is this one": code that traps is outside the claim, and so are floats in the Lean route. It also reports that review found theorems that proved nothing useful, and that audits found holes in the checkers themselves. It says the cheapest wins came from automatic checks on compiler output, not from theorems.

## A taste

The guide's running example, in Alien's brace syntax:

```rust
pub fn debit(balance: i64 where balance >= 0, spend: i64 where spend >= 0)
  -> (i64 where result >= 0 && result <= balance) {
  if spend > balance { 0 } else { balance - spend }
}
```

Nomen can already say the same thing:

```nomen
func debit = (int balance: balance >= 0, int spend: spend >= 0, out int: out >= 0 && out <= balance) {
	if spend > balance {
		return 0
	}
	return balance - spend
}
```

Delete the `if` and Alien rejects the function. Nomen accepts it, and `debit(3, 10)` returns `-7` _(ran)_.

## Worth adapting

### 1. Check result contracts against the body (medium; a safety fix)

Trying the example above turned up a hole in Nomen. A boolean condition on `out` is trusted: callers use it as a fact, but nothing checks that the body delivers it. This compiles and reads outside the array on both native backends _(ran on this branch at `213c5d78c`)_:

```nomen
import System

func pick = (int[] xs, int n, out int: out >= 0 && out < xs.length) {
	return n
}

pub func main = () {
	const xs = [1, 2, 3]
	const i = pick(xs, 40)
	Console.write_line("\{xs.at(i)}")   // prints whatever is in memory
}
```

Without the contract, the same program is correctly rejected with `parameter_constraint_not_verified`.

SPEC says "A boolean term is a condition on the result", and checks two neighbouring forms against the body: length effects, and `out == self.count`. The general form is used across `core/System` (`Map.find_slot`, `Tree.left`, `Graph.edge_target`, `Buffer.alloc`). `src/check/check_function_call.ts` passes it to the caller, and I found no matching check on the function. The check for `out == self.count` lives in `check_return_node` (error `function_out_contract`), which is where the general one would go.

**What it would look like.** At each `return e`, substitute `e` for `out` and prove the condition from the facts in force there, exactly as for an argument. If it can't be proved, report an error at the `return`.

- Raw bodies stay trusted, as they are for length effects.
- Library functions whose result comes from a stored index (`Tree.left`) can't be proved this way. They need a guard, or a marker allowed only in the System library.
- **A stopgap is small:** reject boolean `out` conditions outside the System library until the check exists.

### 2. Break the rules on purpose (small to medium)

Alien keeps lists of deliberate mistakes, each an exact text replacement paired with the proof that must then fail. The run fails if a mistake survives, and also if the text to replace is no longer there. Its compiler checkers have a matching set of bad inputs that must be refused, added to whenever a hole is found.

For Nomen: a script that weakens one constraint in `core/System` at a time (say, drops `index < self.length` from `List.at`) or disables one invalidation rule in `src/check/`, then runs the relevant test files and expects a failure. A change nothing notices is a missing test. Start with the constraints on `List`, `Array` and `Buffer`. Run it by hand: each change costs a compile.

This looks for missing tests. [BLOOD.md](BLOOD.md#fixed-a-hole-on-our-side) suggests a runtime check behind `.at()`, which would catch the hole itself; the bug in item 1 is another reason to have both.

### 3. Say which optimizations didn't happen (medium)

`--opt-notes` lists, per function, where a pass gave up and why; `--fail-on-opt-fallback` turns that into a failed build for functions marked hot. The [design](https://github.com/alienlang/alien/blob/main/docs/designs/compiler/alien-opt-notes-design.md) credits the idea to Rattle.

Nomen's AArch64 backend has its own vectorizer, inliner and register promotion ([docs/PERF.md](../PERF.md)), and today you learn that a loop wasn't vectorized by reading the assembly. A `nomen build --release --opt-notes` could start with that one pass and one line per loop: `main.nm:14: not vectorized: the call to 'f' may change 'xs'`. It pairs with `--trace`, which says where to look. Keep it to passes that already know their reason.

## Not worth adapting

- **S-expressions, and views in other languages.** Ten generated syntaxes solve a problem Nomen doesn't have.
- **Effect tags on every function.** This is the spreading cost described in [ULTRA.md](ULTRA.md#evidence-for-the-effects-question). One detail is worth remembering for the CODE_REVIEW question: function types can be generic over an effect, so a `map` needs no tag of its own.
- **Lean export.** It depends on purity. Item 1 gives most of the everyday benefit.
- **Optional typing.** Nomen's checks depend on complete types.
- **Bundling a database, browser and operating system.** Different goal.

## Evidence and gaps

- Read: README, language introduction, verification guide, parts of the language guide, compiler known issues, the optimization-notes design and the Alien-S introduction. Alien was not run.
- The README has a very large number of speed claims, such as beating `clang -O3` on a standard benchmark set. I didn't check any. It marks its own losses as "Active WIP".
- Thousands of proofs are advertised. I didn't check what they state, and the guide itself warns about vacuous ones.
- Three weeks of public history isn't enough to judge how the language holds up.
- Nomen results marked _(ran)_ used the current source, on the `c` and `aarch64` backends.
