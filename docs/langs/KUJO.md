# Kujo

Kujo is a dynamically typed scripting language for local automation and for scripts that call language models. It has a Rust runtime (a bytecode virtual machine by default, with a tree-walking interpreter kept for compatibility) and a large built-in library: files, processes, HTTP, databases, crypto, and helpers for model APIs. It runs source directly rather than compiling it. A JIT is experimental, and a standalone compiler covers a small subset on Linux x86-64 only. It has numbered stable releases (1.11.0) and a package registry. It is closer to Python or Ruby than to Nomen, so the useful material is in its runtime contracts and tooling, not in its type system.

Repo: [kujolang/kujo](https://github.com/kujolang/kujo) | Site: [kujolang.ai](https://kujolang.ai/) | 30 stars | created 2026-06-10, last commit 2026-12-24 | MIT | written in Rust | read at `65e6c51`

## How it differs from Nomen

| Area        | Kujo                                                                                                  | Nomen                                                            |
| ----------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Typing      | Dynamic. Annotations parse but are metadata; the default `run` never checks them                      | Static, with inference, nullability and constraints              |
| Memory      | Reference counting inside the Rust runtime, with copy-on-write collections                            | Single owner, borrows, `#destroy` at a known point               |
| Errors      | `throw` / `try` / `except`, plus `Result` and `Option` values                                         | `T ! E` results, always checked                                  |
| Indexing    | Out of bounds is a runtime error                                                                      | Proved in bounds, or a runtime-checked accessor                  |
| Integers    | 64-bit, overflow is a runtime error                                                                   | All widths, wraps silently                                       |
| Truthiness  | `0`, `""`, `[]`, `{}` and `null` are false                                                            | Conditions are `bool`                                            |
| Host access | Runtime capability policy: `--untrusted` plus `--allow-*` flags                                       | None yet; see BLOOD.md items 5 and 6                             |
| Concurrency | Eager promises, at most 16 admitted tasks per process, detached `spawn` blocks that nothing waits for | Nurseries, threads and coroutines, cooperative cancellation      |
| Tool output | Documented JSON payloads and exit codes, treated as a compatibility promise                           | Stable error codes in text output; `--json` only on `nomen docs` |

**Types are documentation only.** The [typing policy](https://github.com/kujolang/kujo/blob/65e6c51/docs/OPTIONAL_TYPING_DESIGN.md) says annotated code must behave exactly as if the annotations were missing. The interpreter can print mismatch warnings; the default virtual machine does no check. Almost everything Nomen rejects while compiling, Kujo reports while running.

**Permissions belong to the run, not to the code.** A normal `kujo run` has all the user's access. `--untrusted` starts from nothing, and flags such as `--allow-fs-read` add one kind of access each. The [policy](https://github.com/kujolang/kujo/blob/65e6c51/src/interpreter/capabilities.rs) is a set of 13 booleans checked by built-in functions. Imported modules and tasks inherit it, and a resumed generator gets only what both its creator and its resumer hold. The [security guide](https://github.com/kujolang/kujo/blob/65e6c51/docs/NATIVE_API_SECURITY_POSTURE.md) says plainly that this is not a sandbox. It is possible only because every host call goes through the runtime.

## A taste

Kujo, written for this document:

```
let key := secret(env_required("API_KEY"))
print(key)            // ***
send(reveal(key))     // the one documented way to get the text back
```

The same idea is already an ordinary type in Nomen. This compiles and prints `key is ***` _(ran)_:

```nomen
import System

pub mv struct Secret: Stringable {
	mv string value

	pub func reveal = (self, ref out string) => self.value

	pub func to_string = (self, out string) => "***"
}

pub func main = () {
	const key = Secret("hunter2")
	Console.write_line("key is \{key}")
}
```

## Worth adapting

1. **A `Secret` type in the standard library (small).** In Kujo a secret prints and serializes as `***`, including when nested in a collection, and [`reveal`](https://github.com/kujolang/kujo/blob/65e6c51/docs/AI_RUNTIME.md) is the only documented way out. Nomen can go further, because the type can be move-only (no stray copies) and have a `#destroy` that blanks the bytes. `Env.erase` already blanks an environment variable, so a `Secret.from_env("API_KEY")` could read and erase in one step. Work needed: the type, a decision about JSON (refusing to compile is better than writing `***`), and a check that the C optimizer keeps the blanking store. A struct that derives `Stringable` and holds a `Secret` would redact without extra work, since the derive calls each field's `to_string`.

2. **JSON diagnostics and distinct exit codes for `nomen check` and `nomen test` (small).** Kujo has a written [contract](https://github.com/kujolang/kujo/blob/65e6c51/docs/CLI_MACHINE_READABLE_CONTRACTS.md): JSON on stdout, text on stderr, and separate codes for usage errors, parse errors, runtime failure, I/O failure and internal failure. Nomen did the hard part with the codes in `src/error_codes.ts`, and `CompileError` already carries code, line and column. Missing are a `--json` flag beyond `nomen docs`, and a way to tell "your program is wrong" from "the compiler crashed", since the CLI's own failures all exit with 1. It would also feed ULTRA.md item 3, which wants to record which error code stopped each attempt.

3. **Record and replay for HTTP in tests (medium).** Kujo can [record a model response](https://github.com/kujolang/kujo/blob/65e6c51/docs/AI_RUNTIME.md) to a JSON file named by a hash of the request, then replay it. In strict mode a missing file is an error and the network is never touched. Credentials are kept out of the hash and the file. In Nomen this would be a test helper around `Stream::Http`, whose requests reduce to method, URL, headers and body. The hook should be the test-only swapping BLOOD.md item 6 suggests for `File` and `Time`, with `Http` added to that list.

## Not worth adapting

- **Runtime `--allow-*` flags.** A Nomen program is native code that may contain a `foreign func`, so a check inside the library could be stepped around and would give false confidence. Compile-time limits on dependencies (BLOOD.md item 5) are the honest version. Kujo's 13-way split is a useful reference for that list, particularly separate read, write and delete for files, and direct process execution kept apart from shell strings.
- **Model helpers in the runtime.** Request formats change faster than a compiler release. This belongs in a package.
- **Detached work that nobody joins.** It contradicts Nomen's nurseries.
- **`|>` pipelines.** They help where functions are free-standing. Nomen has methods and extension methods.

## Evidence and gaps

- Read: README, [language specification](https://github.com/kujolang/kujo/blob/65e6c51/docs/LANGUAGE_SPEC.md), typing policy, AI runtime, security posture, secure scripting guide, machine-readable contracts, experimental compiler notes, effect contract design, the start of the capability source and of its import tests, and two examples. Nothing in Kujo was run, and I did not check that every built-in consults the capability policy.
- The memory row rests on `docs/MEMORY.md`, which calls itself a historical description of version 0.9, plus newer notes on copy-on-write in `docs/NATIVE_OWNERSHIP.md`.
- [Effect contracts](https://github.com/kujolang/kujo/blob/65e6c51/docs/EFFECT_CONTRACT_DIRECTION.md) sound like a language feature but are records about whether an external action is safe to retry. The document calls them an unreleased, opt-in prototype.
- The repo holds a great many benchmark and audit documents. I did not evaluate its performance claims.
