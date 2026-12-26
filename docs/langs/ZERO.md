# Zero (zerolang)

Zero is a Vercel Labs experiment in what a coding agent should write. It has been three different things in seven months, and the README now says it has "no programming language to learn, no compiler, and no build step": agents write x86-64, AArch64 or WebAssembly machine code as hex bytes, and the `zero` tool decodes, checks and runs those bytes. People review a plain-language `intent.md` and the running program. It is for agents only, targets Linux ELF executables and WebAssembly modules, and is labelled an experiment.

Repo: <https://github.com/vercel-labs/zerolang> | Site: <https://zerolang.ai> | 6,039 stars, created 2026-05-15, last commit 2026-12-24 | Apache-2.0 | Tool written in TypeScript | Read at `a941e65` (0.18.0), plus the docs at tags `v0.1.0`, `v0.3.0` and `v0.10.0`

## Three versions of Zero

The history matters more to Nomen than the current tool does.

| Version                                                                         | What the agent edits                          | What it was                                                                                                                    |
| ------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| [v0.1](https://github.com/vercel-labs/zerolang/blob/v0.1.0/README.md)           | Text (`.0` files)                             | A small systems language: `shape`, `choice`, `raises` / `check`, `ref<T>` / `mutref<T>`, a `World` capability passed to `main` |
| [v0.3](https://github.com/vercel-labs/zerolang/blob/v0.3.0/README.md)           | A stored semantic graph, through `zero patch` | The same language, with text demoted to a printed view of the graph                                                            |
| [v0.10](https://github.com/vercel-labs/zerolang/blob/v0.10.0/README.md) onwards | Bytes in named ranges of an executable        | No source language                                                                                                             |

The repository doesn't say why the language was dropped, and I found no measurement comparing the three.

## How it differs from Nomen

| Area             | Zero today                                                                                  | Nomen                                                              |
| ---------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Source of truth  | The executable `app`; hex with comments is the view                                         | `.nm` text                                                         |
| Types            | None; a routine has a JSON contract giving registers, ranges and buffer spans               | Structs, enums, generics, traits, nullables                        |
| Memory safety    | A checker works out register ranges and refuses any access it can't bound                   | Ownership, borrows and constraints, checked before code generation |
| Loops            | Must be shown to end                                                                        | Not checked, apart from the cancellation warning in task code      |
| Effects          | An executable lists the system calls it may make (`allowed_syscalls`), checked in the bytes | Not visible in signatures or the manifest                          |
| Proof            | Optional: a JSON spec per routine, given to an SMT solver                                   | Constraints, discharged by the checker's own flow analysis         |
| Standard library | A catalog of copied-in routines, each with contract, tests and digest                       | `core/System`                                                      |
| Diagnostics      | One JSON object per failure, with `code`, `offset`, `violatedInvariant` and source line     | Text, with a stable code and a `See:` link                         |
| Agent access     | Command line, bundled skill, language server, read-only MCP server                          | Command line, `NOMEN_AGENTS.md`, `nomen lsp`                       |

**Both refuse what they can't prove.** Zero's checker and Nomen's `.at(i)` have the same policy: no proof, no program. Zero adds a second opinion. Two separately written decoders read every byte, and a disagreement is itself a refusal. Nomen's prover has no second opinion, and [BLOOD.md](BLOOD.md#fixed-a-hole-on-our-side) records a case where it was wrong.

**The proofs cover small routines, not programs.** The README is open about this: the `pingpong` server has six proved routines totalling 243 bytes, and its main loop is covered by tests alone.

## A taste

Summing the bytes of a buffer, from Zero's quick start, with comments added:

```text
0000: 31 c0          ; sum = 0
0002: 48 85 f6       ; empty input?
0005: 74 11          ;   return
0007: 31 d2          ; i = 0
0009: 0f b6 0c 17    ; load byte i
000d: 48 01 c8       ; sum += byte
0010: 48 ff c2       ; i += 1
0013: 48 39 f2       ; i < len?
0016: 72 f1          ;   loop
0018: c3             ; return
```

The empty-input test on the second line is required: without it the checker can't bound the first load. In Nomen the loop header carries the same fact:

```nomen
func sum = (int[] xs, out int) {
	var total = 0
	for i of 0 .. xs.length {
		total += xs.at(i)
	}
	return total
}
```

## Worth adapting

### 1. `nomen check --json`, and a way to apply fixes (small)

**There.** v0.1 had the plainest version of this. [`zero check --json`](https://github.com/vercel-labs/zerolang/blob/v0.1.0/docs-site/articles/diagnostics.md) printed a versioned packet with code, position, `expected`, `actual` and a named repair, and `zero fix --plan --json` printed the edit without applying it. Every fix carried a safety label: `format-only`, `behavior-preserving`, `local-edit`, `api-changing` or `requires-human-review`.

**Here.** The data already exists. `CompileError` has a code, position and optional `quick_fix` (`src/check/utils/QuickFix.ts`), but the comment on that type says the CLI ignores it. Only the language server offers fixes, and `nomen format` applies the ownership-spelling ones (`src/format_ownership.ts`). `--json` exists for `docs` only.

**Shape.**

```bash
nomen check --json          # proposed: one object, with a schema version
nomen check --fix           # proposed: apply the fixes marked safe, then check again
```

Add one field to `QuickFix` saying whether the edit can change behaviour or a public signature, and have `--fix` skip those. The loop in `format_ownership.ts` (apply, check again, stop after 12 rounds) can be reused. This touches `cli/src/format_errors.ts`, `cli/src/args.ts` and the `QuickFix` type. Positions must go through the same file-marker lookup the text output uses.

### 2. Test the agent guide by removing parts of it (small, after ULTRA.md item 3)

[ULTRA.md item 3](ULTRA.md#3-measure-how-well-agents-write-nomen) proposes measuring how well agents write Nomen. Zero's [evaluation runner](https://github.com/vercel-labs/zerolang/blob/main/bench/gate-eval/README.md) adds a useful twist: it reruns the same tasks with one section of the skill, or one subcommand, taken away. That answers "does this section of `NOMEN_AGENTS.md` earn its length?" The runner also fixes tasks and pass marks before a run and charges failed runs at full budget. Its live results are marked "not measured", so copy the method and not a conclusion.

### 3. Keep a check the prover says is unnecessary (small to medium)

This is a second argument for the debug or `--audit` build that BLOOD.md suggests, with bounds checks left in. Zero's rule is that a wrong checker should be caught by something that doesn't share its code. A runtime check at each `.at()` in `nomen test --audit` is Nomen's cheapest equivalent.

## Not worth adapting

- **Machine code as source.** It gives up portability, types and any review of the code itself.
- **The program as a graph database.** v0.3's `zero patch` rejected stale or ill-typed edits, which is attractive, but it needed import, export and reconcile commands to keep text and graph in step. The project abandoned it.
- **A `World` parameter for capabilities.** It has the function-colouring cost that [BLOOD.md item 6](BLOOD.md#6-declared-services-needs-and-provide) discusses. Item 5 there (limits on dependencies) is the better first step.
- **A catalog of copied-in routines.** `core/System` and locked git dependencies already do this job.
- **An MCP server.** Zero's spawns its own command line for each call. An agent with a shell gains little from it once `--json` exists.
- **Code-only refusals such as `IFC003`.** Nomen's `snake_case` names are easier to read and already link to an explanation.

## Evidence and gaps

- Read: README, [artifact contract](https://github.com/vercel-labs/zerolang/blob/main/docs/artifact-contract.md) (in part), failure codes, verifier and MCP docs, changelog, the `seq` example, one catalog entry, and the v0.1 language, diagnostics and CLI docs.
- Not run. I didn't test the checker's soundness; the repository has a large set of soundness and fuzz tests.
- The benchmark page says no scorecard or measured result is published. There is no evidence yet that agents do better writing bytes.
- Proofs are behind an experimental flag. The project commands don't accept WebAssembly targets yet.
