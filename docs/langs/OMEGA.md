# Omega

Omega is a systems language in which the compiler must prove, by default, that a program doesn't overflow, index out of range, divide by zero, run out of stack or loop forever. Anything a function may do beyond that, such as crash, block or reach the console, is part of its signature. It aims at kernels, firmware and other software that needs an audit. The first release, 0.1.0, came out on the day of reading. (The language index lists another, unrelated Omega; this one is CathedralOS/Omega.)

[Repo](https://github.com/CathedralOS/Omega) · 4 stars · created 2026-06-20, last push 2026-12-25 · Apache-2.0 or MIT · compiler in Rust, with a second one in Omega · read at `19141bf`

## How it differs from Nomen

| Area            | Omega                                                                     | Nomen                                            |
| --------------- | ------------------------------------------------------------------------- | ------------------------------------------------ |
| Overflow        | Must be proved absent, or use `+%` (wrap), `+!` (trap) or a clamping form | Wraps                                            |
| Loops           | Tail calls between nested functions, with a proof that they end           | `for`, `while`                                   |
| Panics          | `crashes?` in the signature, with the condition                           | Not visible                                      |
| Effects         | What a function reaches is inferred; a written limit is checked           | Not tracked                                      |
| Contracts       | `requires` and `ensures`, both checked against the body                   | Parameters checked; results trusted (known bug)  |
| Type invariants | Hold whenever a value is handed on                                        | Checked at construction and on the field written |

### Everything is a promise, and the promises spread

Functions are called _machines_, and control moves by `transition` between small nested ones. If a function may crash, block or suspend, it says so, and so does each of its callers. A signature then tells an auditor a great deal.

The price is visible in the project's own samples. In the [file journal](https://github.com/CathedralOS/Omega/tree/19141bf/samples/programs/systems/file_journal), `main` lists six things it reaches, and `blocks?` is repeated on nearly every nested machine and call. This is function colouring, which Nomen has rejected. One part works differently: what a function _reaches_ is [inferred](https://github.com/CathedralOS/Omega/blob/19141bf/wiki/spec/language/effects.md), and writing it down is optional. If you do, it is an upper limit, and the error names the call that exceeds it. That is the shape Nomen would want.

### Invariants may break, if nobody can see

A struct's rule often spans two fields, and two fields can't be written at once. Omega allows the rule to be false between the writes. It must be true again before the value is read as valid, passed on, borrowed or returned, including on error paths. The guide calls this gap an [invariant window](https://github.com/CathedralOS/Omega/blob/19141bf/wiki/language_guide/chapter_11_invariant_windows.md).

## A taste

A division that states when it crashes, and a caller that rules it out:

```text
machine divide(total: u32, count: u32) -> u32
crashes? Trap count == 0
{ ... }

machine share(total: u32, count: u32) -> u32
{
    transition count == 0 {
        true -> 0
        false -> divide(total, count)
    }
}
```

Nomen reaches the same place with a constraint, and `divide` can't be called wrongly at all _(ran)_:

```nomen
func divide = (int total, int count: count != 0, out int) => total / count

func share = (int total, int count, out int) {
	if count == 0 {
		return 0
	}
	return divide(total, count)
}
```

## Worth adapting

**1. Invariant windows, as the rule for constraints across fields (medium).** Today Nomen checks only the constraint of the field being written (FOLLOWUP.md, "Writing one field can break another field's constraint"). [RATTLE.md](RATTLE.md) item 1 suggests replacing the whole value whenever two fields are related. Omega's rule is kinder, and accepts code that Nomen programmers already write:

```nomen
struct Span {
	var int lo
	var int hi: hi >= lo
}

func shift = (ref Span s, int delta: delta >= 0 && delta < 1000) {
	s.lo += delta      // hi >= lo may be false here
	s.hi += delta      // true again
}
```

- This compiles today, because the first write isn't checked against `hi` at all. With the fix from RATTLE.md it would become an error.
- With windows, a write that may break a constraint marks the struct as _open_. The checker must prove the constraint again before the struct is passed, borrowed, captured or returned, or before a read relies on it. The error should name both the write and the point of use.
- Proving `shift` needs the checker to see that adding the same amount to both sides keeps the order, and that neither addition wraps. If that is too much at first, ship the whole-value rule and add windows later. Existing programs would then break only once, in the strict direction. In the first version, a window still open at the end of a branch or loop body should be an error.

**2. Constraints on enum payloads (small to medium, after result constraints are checked).** An Omega case can carry a fact: a "found" case whose index is known to be in range. In Nomen this is a parse error today _(ran)_:

```nomen
enum Lookup {
	case found(int index: index >= 0 && index < 4)     // proposed
	case missing
}
```

The constraint would be proved where the case is built and known inside the `match` arm. It reuses the syntax for parameters and fields. Payloads are the simplest place to start, because a payload that can't be reassigned needs none of the machinery in item 1.

**3. Exclusions chosen by the program (evidence for BLOOD.md item 5).** An Omega build can [forbid](https://github.com/CathedralOS/Omega/blob/19141bf/wiki/spec/build/behavior_exclusions.md) a kind of behaviour, such as writing files or crashing, in the finished executable. Library signatures don't change. The check runs on what is actually linked, so an unused network function in a dependency doesn't count. That is a good rule to copy if [BLOOD.md](BLOOD.md) item 5 goes ahead.

## Not worth adapting

- **Proof that every loop ends.** Nomen's servers and UI loops aren't meant to.
- **Crashing, blocking and suspending written on every caller.** Function colouring.
- **Overflow proofs by default.** Too costly for ordinary code. Checked methods are already on BLOOD.md's list.

## Evidence and gaps

- Read: the README, five chapters of the guide, the specification pages on effects, invariant windows, build exclusions and package review, and one sample program. Nothing was built or run. The repository holds over 37,000 files, so this is a small part of it.
- The README describes its guarantees as design guarantees within stated trust boundaries. The compiler's own transformations are trusted, not proved.
