# Millipede

Millipede is a small systems language embedded in Lean 4, the proof assistant. A function is compiled and proved in the same file, and the project claims that the machine code behaves as the source says, within stated bounds on stack and instructions. It is meant for critical code that a language model writes and a person can't fully review: parsers, protocols, cryptography, firmware. Its author is Graydon Hoare, who started Rust. It targets Linux on x86-64, AArch64 and RISC-V, macOS on arm64 and Windows on x86-64, with its own assembler and linker.

[Repo](https://github.com/graydon/millipede) · 67 stars · created 2026-11-16, last push 2026-12-24 · MIT according to the README (no licence file) · written in Lean 4 · read at `10f3d74`

## How it differs from Nomen

| Area                           | Millipede                                          | Nomen                                       |
| ------------------------------ | -------------------------------------------------- | ------------------------------------------- |
| Heap                           | None                                               | Owned values, freed at the end of the scope |
| Loops                          | All bounded; there is no `while`                   | Any                                         |
| Overflow, indexes, conversions | Each must be proved safe                           | Indexes proved; integers wrap               |
| When a proof fails             | The programmer, or a model, writes one in Lean     | Add a guard or use a named alternative      |
| Results                        | `ensures`, proved against the body                 | Trusted (known bug)                         |
| Slices                         | Can be passed down, never stored or returned       | `view` can be returned                      |
| Failed calls                   | `atomic` functions leave their arguments unchanged | No such promise                             |
| Compiler                       | Proved for each target, with assumptions listed    | Tested                                      |
| Speed                          | Its README says it is slow and generates poor code | Native speed through its own backend or C   |

### The proof reaches the executable

Most verified languages prove facts about source and then trust a compiler. Millipede's main theorem covers the bytes: the program never gets stuck, makes the same external calls as its source, and stays within its limits. A [ledger](https://github.com/graydon/millipede/blob/10f3d74/doc/status.md) beside each executable lists what was assumed, including the processor model, the loader and any C code.

The README is frank about how far to trust this. The code is mostly written by a language model, and the author says they can't be highly confident that every claim is true. The interesting part for Nomen is how the project tries to catch itself being wrong.

### A failed call changes nothing

An `atomic` function promises that if it returns an error, everything it was lent for writing is as it was before the call. The [check](https://github.com/graydon/millipede/blob/10f3d74/doc/REFERENCE.md#failure-atomicity) is mostly about order. A body is refused if a write to such a parameter may be followed by an error return, and the message names both. There is no rollback: you validate first and write second.

## A taste

A reader that skips one leading space, written after the examples in its reference. The guard in the first line is what proves `peek` and `advance` safe:

```text
mp def skipSpace (r : &mut Reader UInt8) ensures result ≤ 1 : UInt64 := do
  if r.len == 0 then return 0
  if r.peek != 32 then return 0
  r.advance 1
  1
```

In Nomen the position is an ordinary number passed alongside the text. This reads one digit _(ran)_:

```nomen
func digit = (view string s, int at: at >= 0, out int?) {
	if at >= s.length {
		return null
	}
	const c = s.at(at)
	if c < '0' || c > '9' {
		return null
	}
	return (c as int) - 48
}
```

## Worth adapting

**1. A promise that a failed call changed nothing (small to medium).** This compiles in Nomen and prints `1 0`: the call failed, and the total is half updated _(ran)_.

```nomen
func add_line = (ref Totals t, string line, out ! BadLine) {
	t.count += 1
	if line.length == 0 {
		return .empty
	}
	t.sum += line.length
}
```

- The caller handles the error, as `T ! E` makes them, and carries on with a damaged value. Nothing in the signature warns of it.
- Proposed: an opt-in mark on functions that return `! E` and take `ref`. In a marked function, no path may write to a `ref` parameter (or `ref self`) and then return an error. A call to another marked function counts as a write only when it succeeds.
- The check needs the order of statements and no arithmetic, so it doesn't depend on the constraint prover. The early return from `!` counts as an error return.
- Loops are the awkward case: a loop that writes and can also fail would be refused. The answer is to build a new value and assign it at the end, which is good practice anyway.
- Candidates in System are parsers and anything that decodes into a caller's buffer. Try it there before settling on a name. "Atomic" would be confused with atomic integers.

**2. Prove that each check can fail (small).** The [audit script](https://github.com/graydon/millipede/blob/10f3d74/scripts/audit.sh) rejects unfinished proofs, unlisted assumptions and claims without evidence. A second script plants a fault for each audit rule and confirms that the rule catches it. SUMMARY.md already has a folder of false claims and planted compiler bugs. The addition is to cover the _test tools_: `--audit` should be shown to catch a planted leak and a planted double free, and the shared-program test runner to notice a wrong output. A checker that silently stops working looks the same as a clean run.

**3. A reader that only shrinks (medium).** Millipede's `Reader` is a window over a slice. You can look at the front, advance, or split off a part, and the window can't grow. Its bounds are always known, so parsing loops need no index arithmetic and no extra proof.

- It adds to the loop facts and index types in SUMMARY.md by avoiding the index altogether, which suits `core/System` parsers well.
- Nomen can't express it as a library type today. A struct with a `view` field can't be passed to a function _(ran)_: "structs with 'view' fields are scope-local". A reader is only useful if helpers can take it by `ref`.
- So this depends on allowing such structs to be passed down, though not stored or returned. That is the rule Millipede uses for slices, and it is worth studying on its own.

**4. List assumptions beside the guarantee (evidence).** SUMMARY.md proposes a page on what `check` guarantees. Millipede's ledger is a good model for the second half: each trusted part has a name, so a claim can say exactly which ones it rests on.

## Not worth adapting

- **Embedding in a proof assistant.** Users would have to write proofs, and Nomen's appeal is that they don't.
- **No heap and no `while`.** Right for firmware, wrong for Nomen's programs.
- **Limits on instruction counts.** The bounds are loose; its documents charge a CRC-32 loop 16,384 instructions a byte.
- **Proving Nomen's compiler.** The comparison runs and planted bugs in SUMMARY.md give much of the confidence at far lower cost.

## Evidence and gaps

- Read: the README, NEWS, the status page, most of the reference, parts of the decision records and the audit script. Nothing was built and no proof was checked.
- By its own account the compiler and proofs are about 95,500 lines. Its status page reports programs running at 1.00 to 3.64 times the time of `gcc -O1`. I haven't verified either.
- The proofs for AArch64 and RISC-V rest on more axioms than the one for x86-64, because they use a solver step that Lean doesn't check in its core.
- It is about five weeks old, and an earlier version of the design was dropped in week three, so details will change.
