# Mojo

Mojo is Modular's systems language with Python-like syntax, aimed at fast numeric code on CPUs and GPUs. It has single ownership, compile-time checked references, destruction at last use and a large compile-time language. It compiles through MLIR and LLVM. Version 1.0 came out in August 2026, and there have been three releases since. The substance matches the attention. Its memory safety is still incomplete, and its own roadmap says so.

**Facts.** [modular/modular](https://github.com/modular/modular), [mojolang.org](https://mojolang.org/), 30,324 stars (shared with the MAX inference platform in the same repo), created 2023-04-28, last commit 2026-12-24, compiler in C++, library in Mojo. Read at `2bd626c`, just after [v1.3.0](https://github.com/modular/modular/blob/2bd626c/Mojo/docs/site/releases/v1.3.0.md). Not run. Nomen results marked _(ran)_ come from this branch's compiler.

**What is open.** All of Mojo: the [README](https://github.com/modular/modular/blob/2bd626c/README.md) lists the standard library as open since March 2024 and the compiler since August 2026, both under Apache 2.0 with LLVM exceptions. The repo has [build instructions](https://github.com/modular/modular/blob/2bd626c/Mojo/docs/compiler/WorkingInOSRepo.md) for the compiler. Parts of MAX, which is not Mojo, use Modular's own [MAX licence](https://github.com/modular/modular/blob/2bd626c/Licenses/README.md), marked file by file. Outside compiler contributions are [limited](https://github.com/modular/modular/blob/2bd626c/Mojo/docs/contributing/contribution-areas.md) to bug fixes and refactors.

## How it differs from Nomen

| Area              | Mojo                                                                                                                                   | Nomen                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Parameters        | Read borrow by default; `mut`, `var` (owned), `ref`, `deinit`                                                                          | Read borrow by default; `ref`, `mv`                 |
| Moves             | `x^`                                                                                                                                   | `mv x`                                              |
| Where refs point  | An _origin_, part of the reference's type                                                                                              | Inferred per function; not in the type              |
| Destruction       | After the last use, even in mid-expression                                                                                             | At the end of the scope                             |
| Must-finish types | `struct T(not Deinitable else "call 'close()'")`                                                                                       | None ([SUMMARY.md](SUMMARY.md) item 25)             |
| Array bounds      | Checked at run time on the CPU, unchecked on the GPU                                                                                   | Proved at compile time                              |
| Value constraints | `where` on compile-time parameters only                                                                                                | On runtime parameters, fields and variables         |
| Compile time      | Ordinary functions run in an interpreter; types take values as parameters                                                              | `#if`, `#for`, `META`; no compile-time calls        |
| Vectors           | `SIMD[.float32, 4]` is a type; every sized number is a one-wide vector                                                                 | No vector type; the backends vectorize simple loops |
| Errors            | `raises`, typed or not, with `try`/`except`                                                                                            | `T ! E`                                             |
| Concurrency       | `async` is [a draft](https://github.com/modular/modular/blob/2bd626c/Mojo/proposals/async-design.md), with function colouring accepted | `async { }`, `Coroutine`, `Thread`, uncoloured      |
| Privacy           | A naming convention; access control is on the roadmap                                                                                  | `pub`, `internal`, unmarked                         |

**Origins.** An [origin](https://github.com/modular/modular/blob/2bd626c/Mojo/docs/site/manual/values/lifetimes.mdx) says which variable a reference comes from and whether it may be written through. It does two jobs. It lets the compiler reject misuse, and it keeps the owner alive for as long as the reference is used. A function that may return either of two arguments says `-> ref[a, b] String`. Nomen usually infers this, which is easier to read, but its answer isn't written down anywhere the caller can see ([SUMMARY.md](SUMMARY.md) item 23).

Until v1.3.0, an origin tracked the list but not its buffer. Holding a pointer from a list across an `append` [compiled and read freed memory](https://github.com/modular/modular/blob/2bd626c/Mojo/docs/site/releases/v1.3.0.md). Version 1.3 adds _interior origins_ to much of the library to catch that. The [roadmap](https://github.com/modular/modular/blob/2bd626c/Mojo/docs/site/project/roadmap.mdx) still lists finishing them as not started. Nomen already makes this check for all code, apart from the gaps in FOLLOWUP.md and the one below.

**Last-use destruction.** It frees memory early and lets the last use become a move. The cost is in Mojo's [own guide](https://github.com/modular/modular/blob/2bd626c/Mojo/docs/site/manual/lifecycle/death.mdx): a lock guard that nobody reads again is released straight away, with no compile error, and you must write `_ = guard` to hold it. The same applies to an owner whose pointer has lost its origin. Nomen's scope rule has neither problem.

**Constraints are matched, not proved.** Mojo's [`where`](https://github.com/modular/modular/blob/2bd626c/Mojo/docs/site/manual/metaprogramming/constraints.mdx) looks like Nomen's constraints but works on compile-time values, and mostly by comparing expressions. Knowing `size >= 2` doesn't satisfy `size >= 1`. Nomen's prover does much more.

## A taste

Adapted from the [explicit destruction guide](https://github.com/modular/modular/blob/2bd626c/Mojo/docs/site/manual/lifecycle/explicit-destroy.mdx). Letting `tx` go out of scope is a compile error that prints the message.

```mojo
@fieldwise_init
struct Transaction(not Deinitable else "call 'commit()' or 'rollback()'"):
    def commit(deinit self) raises:
        pass
    def rollback(deinit self):
        pass

def main() raises:
    var tx = Transaction()
    tx^.commit()
```

## Found in Nomen on the way

Mojo rejects a call that passes a value mutably and also passes a reference into it. Nomen does too for whole values and fields, but **not when the second argument is a slice** _(ran)_:

```nomen
import System

func grow = (ref List<int> dst, view int src) {
	for i of 0..1000 {
		dst.push(i)
	}
	for x of src {
		Console.write_line("\{x}")      // should print 7; prints 4
	}
}

pub func main = (Init init) {
	var xs = List<int>()
	xs.push(7)
	grow(ref xs, xs.slice(0, 1))        // accepted
}
```

It passes `check` with only a field-effects warning, prints a stray value on aarch64 and C, and AddressSanitizer reports a use after free. The method form, `bag.grow(bag.items.slice(0, 1))`, does the same. The cause is in `src/check/utils/param_aliasing.ts`: `place_of` gives no answer for the result of a call, so the argument is skipped. The checker already tracks which variable a stored slice came from, so the fix is probably to use that here.

The second bug, a destructor that reads a view of something already freed, is in [WYZER.md](WYZER.md#found-in-nomen-on-the-way).

## Worth adapting

**1. A message on a constraint.** _Small. New._ `where n >= 0 else "n must be nonnegative"` prints the author's words under the generic error. Nomen says "Parameter constraint cannot be verified" and repeats the expression, which explains what failed but not why the rule exists or what to do:

```nomen
// proposed
pub func chunk = (self, int size: size > 0 else "use .slice() for the whole list", out ...) { ... }
```

`else` can't follow an expression in a parameter list today, so the syntax is free. It touches the parser, the tree-sitter grammar, the formatter, `nomen docs`, and the places that report the error. It is the author's half of [SUMMARY.md](SUMMARY.md) item 12.

**2. Details for must-finish types.** _Adds to SUMMARY item 25._ Three decisions carry over:

- The type can carry the message naming its endings. Without one, the compiler lists the methods that consume the value.
- A finisher that fails has still consumed the value, so there is no second attempt. That is the simplest rule for `out ! E`.
- A generic function that drops a `T` must say that `T` may be dropped. `List<T>` and `Channel<T>` would need this before they could hold such a value.

It also confirms that methods should be able to consume their receiver. Nomen rejects `mv self` _(ran)_.

**3. Compile-time calls, limited.** _Large. Adds evidence to [COMPTIME_COMPARISON.md](../COMPTIME_COMPARISON.md), gap 3._ Mojo runs ordinary functions during compilation, but not file access, foreign calls or functions that can raise. Those limits are a good starting set. The cost is also visible: v1.3 lets the interpreter load a prebuilt shared library, so that [expensive work can run as compiled code](https://github.com/modular/modular/blob/2bd626c/Mojo/docs/site/releases/v1.3.0.md). Constant tables are the case we have ([ULTRA.md](ULTRA.md)). Start there.

**4. Test the errors the docs quote.** _Small. Adds to SUMMARY item 33._ Example files ending in [`_compile_error.mojo`](https://github.com/modular/modular/blob/2bd626c/Mojo/docs/site/code/README.md) must fail to build with the message the page shows. Few pages use it yet. `test/spec/` checks that error examples fail. Checking the quoted text as well would keep SPEC.md's `// Error:` comments honest.

## Not worth adapting

- **Last-use destruction by default.** See above. Freeing plain buffers early, where no `#destroy` can notice, would be safe, but nothing in our benchmarks asks for it.
- **Origins as type parameters.** They make signatures like `ref[origin_of(self.o_ptr[])]` part of everyday library code. A `from` clause covers the cases inference can't.
- **`SIMD` as the base of all numbers.** It suits GPU kernels. For Nomen a fixed-width vector type would be a large addition to three backends, and loops over arrays already vectorize on aarch64 ([PERF.md](../PERF.md)). Revisit if someone writes a kernel the vectorizer can't handle.
- **Bounds checks that vanish on one target.** The same source is safe on the CPU and undefined on the GPU.

## Evidence and gaps

- Read: the READMEs and licences; the manual on ownership, origins, destruction, explicit destruction, constraints and compile-time evaluation; the numeric types reference; the roadmap; parts of the 1.3.0 notes; and the bounds-checking and async proposals. I did not read the compiler's source, so "how" here means as documented.
- GPU programming, Python interop and MAX were left out because Nomen has nothing to compare them with.
- The docs say they are checked against a named compiler build. Speed claims in the README were not checked.
