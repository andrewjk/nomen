# Evergreen

Evergreen is a systems language in which safety is something you prove. Its one rule is that memory must never be read as the wrong type. Freed memory, uninitialised memory and out-of-range indexes are all cases of that rule. Pointers may alias freely, and contracts, type invariants and written proofs show that each use is sound. It is for people who would otherwise write C and are willing to prove it. It builds Linux executables for x86-64 and a limited form of WebAssembly, and has an interpreter and a browser playground. The compiler is a bootstrap version, and the repository's commits span three days.

Repo: <https://github.com/jordan-bonecutter/evergreen> | Site: <https://evergreenlang.net> | 48 stars, created 2026-10-27, last commit 2026-10-29 | No licence found, so take ideas and not code | Written in Rust | Read at `88c6a3b`

**Does the substance match the attention?** The attention is modest, and there is more here than it suggests. The proof work is serious and its documents list their gaps carefully. The site's claim to be safer than Rust describes the aim, since concurrency and shared ownership between threads don't exist yet.

## How it differs from Nomen

| Area                 | Evergreen                                                                  | Nomen                                                    |
| -------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------- |
| Safety comes from    | Proofs about memory, some written by hand                                  | Ownership and borrow rules, with facts from guards       |
| Mutable references   | May alias; a function lists what it modifies                               | May overlap; a mutation ends borrows it could break      |
| Type invariants      | Any rule over the fields, held at every write                              | One field at a time, checked for the field being written |
| Uninitialised memory | In the type: a slot is `T` or an empty `shape(T)`                          | Hidden inside library containers                         |
| Integer overflow     | Gives an unspecified value, and proofs may assume nothing about it         | Wraps, and **the prover ignores that**                   |
| Loops                | Invariants and a decreasing measure, written by hand                       | Facts from the loop's shape and conditions               |
| Trust                | `trustme` accepts a claim; `--deny-trust` rejects the build if any is used | `#raw` and `foreign func`; `--audit` for leaks           |
| Proof checking       | A small separate checker replays saved proofs                              | The checker is trusted                                   |

**Its containers have no compiler magic.** `Vec` is ordinary Evergreen code whose type says that slots below the length are full and the rest are empty ([docs](https://github.com/jordan-bonecutter/evergreen/blob/HEAD/docs/vec.md)). Nomen's `List` and `Buffer` rest on `#raw` blocks that nobody checks. The price is that `push` requires proof of spare room, and growing is a separate, explicit step.

**Its overflow rule is sound where Nomen's isn't.** Nothing can be proved about `n + 1` unless `n` is shown to be below the maximum. Nomen's prover treats `i + j` as exact arithmetic while the program wraps, which is a known hole ([SUMMARY.md](SUMMARY.md), bugs). The fix proposed there needs the same rule: no facts from a sum that might wrap.

## A taste

A type with an invariant over two fields, written after its examples:

```evergreen
type Span struct {lo: usize, hi: usize} where (
    fact ordered = lo <= hi;
    ordered
);

update(span) lifts ordered {
    span.lo = 40;        // ordered may be false here
    span.hi = 45;        // and must hold again at the brace
}
```

## Worth adapting

### 1. A block that marks where a rule is broken (medium, with item 24)

SUMMARY.md item 24 says that a rule across two fields needs a way to change both. [OMEGA.md](OMEGA.md) item 1 suggests letting the checker notice when a rule is broken and require it again before the value is used. Evergreen has the explicit version of the same idea, [`update … lifts`](https://github.com/jordan-bonecutter/evergreen/blob/HEAD/docs/bootstrap.md):

- The block names the value and the rules being suspended. Rules it doesn't name still hold at every write.
- Every suspended rule must hold again at the closing brace.
- A whole value that is open can't be passed to a function expecting a valid one.
- The same value can't be opened twice, even under two names. That matters in any language where references overlap, Nomen included.

**In Nomen,** writing two related fields passes `check` today _(ran)_, because the first write isn't tested against the second field's constraint. A block could look like this:

```nomen
// proposed
update s {
	s.lo += delta
	s.hi += delta
}
```

I would still start with Omega's version, since it accepts existing code and adds no syntax. The block is the better fallback if finding the end of an open stretch proves hard with branches, loops and early returns, because the brace settles it. Two of Evergreen's restrictions are worth taking for either form: no early exit while a rule is broken, and refusing a second reference to the same value. It touches field-write checks, the borrow tracker and, for the block, the parser, grammar and formatter.

### 2. Refuse a build that rests on trusted claims (small)

`--deny-trust` fails if any admitted claim was used, and otherwise the result is labelled as checked _with trusted assumptions_ rather than verified ([docs](https://github.com/jordan-bonecutter/evergreen/blob/HEAD/docs/proof-evidence.md)). For Nomen, the same report would list the `#raw` blocks and `foreign func` declarations a program reaches outside System. That is the first half of [BLOOD.md](BLOOD.md) item 5, capability limits on dependencies. What Evergreen adds is the wording: a pass that depends on trust shouldn't print the same line as one that doesn't.

## Not worth adapting

- **Written proofs.** Tactics, lemmas and erased bookkeeping code are a second language to learn.
- **Unspecified results on overflow.** They keep proofs honest, but a program that overflows then does something nobody can predict. Nomen can keep wrapping and simply stop drawing facts from it.
- **Unrestricted aliasing.** It works only because everything else is proved.
- **Replayable proof files.** They matter when proofs are slow or come from someone else. Nomen's are neither. Item 31, a list of accepted proofs, gives most of the benefit.

## Evidence and gaps

- Read: the README, most of the documents on pointers, proofs, ownership, scalars and storage (some in part), and several examples. The playground wasn't used, and nothing was built or run.
- By its own documents: thread-safe sharing isn't implemented, the front end and native code generator are trusted, loops aren't yet covered by the separate proof checker, generic code is checked only for the types it is used with, and large proofs can hit a work limit.
- The README ends with the original design sketch, and says that not all of it exists. I relied on the documents instead.
- The Nomen claim was run at `213c5d78c`.
