# Alang

Alang is a small interpreted language for composing AI agents. It looks like Python, but values never change and data flows through pipes. Agents, tools, prompt templates and MCP servers (the protocol agents use to reach outside tools) are built in. It isn't a systems language, and it overlaps with Nomen very little.

**Facts:** [agentlanguage/alang](https://github.com/agentlanguage/alang) · Apache-2.0 · written in Go · created 2026-12-09, last pushed 2026-12-11 · 21 stars · read at `020747d`. The only listed contributor is `rakyll` (Jaana Dogan), which ties it to the "Alang @rakyll" entry in [the thread](https://x.com/southpolesteve/status/2135790792124026905). Several unrelated projects share the name.

## How it differs from Nomen

| Area            | Alang                                                                       | Nomen                                                                |
| --------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Purpose         | Scripts that run agents                                                     | Native programs                                                      |
| Execution       | Tree-walking interpreter, REPL, browser playground                          | AArch64, C and JavaScript backends                                   |
| Types           | Dynamic; hints on tools become the schema the model sees                    | Static, inferred                                                     |
| Mutation        | None: `config \| {...}` makes a new dict                                    | Ownership with `mv`, `ref` and `view`                                |
| Errors          | `try` / `except`; the error is a message string                             | `T ! E`, typed error enums                                           |
| Concurrency     | `spawn` / `await`; one failure cancels the rest; `race`                     | `async { }` waits for its tasks; `Task.race`, `Task.any`, `Task.all` |
| Outside effects | Can happen anywhere, but file writes, shell and unknown MCP tools ask first | Not visible in signatures, no run-time prompt                        |
| Modules         | A directory is a module; files in it need no imports                        | The same: files in a folder are one module                           |

The main contrast is where control sits. Nomen decides at compile time what a program may do with memory, and says nothing about what it may do to the machine. Alang checks almost nothing at compile time, but stops at run time before a risky action and records the decision in a trace.

## A taste

Adapted from the README:

```python
@tool
def word_count(text: str) -> int:
    "Counts the words in a text."
    return len(text.split())

editor = agent(instructions="You are a meticulous editor.", tools=[word_count])
editor("Rewrite the text in under 20 words.", text=read("draft.md"))
```

## Worth adapting

1. **A function signature as a tool schema (small, library).** `@tool` turns type hints and the docstring into the JSON schema a model needs. Nomen's `META` reflection already walks struct fields, so a `ToolSchema` derive over an argument struct could produce the same thing with no new syntax. It only makes sense as a package, and only once someone writes an agent in Nomen. Reflection covers structs and enums, so the arguments would be a struct instead of the function's own parameters.
2. **Failure cancels siblings (medium).** Alang does this by default. In Nomen, leaving the block early with `!` already cancels the rest, but a failure nobody has read yet doesn't. It is one more data point for the opt-in form that [ASYNC.md](../ASYNC.md) leaves open and [BLOOD.md](BLOOD.md) lists under smaller things.

## Not worth adapting

- **Agents and prompts as language features.** They change faster than a compiler should.
- **Run-time permission prompts.** They suit an interpreter that runs untrusted steps. For Nomen, limiting dependencies at build time ([BLOOD.md](BLOOD.md) item 5) is the better fit.
- **Control flow inside string templates.** Convenient for prompts, but interpolation plus `StringBuilder` covers ordinary text.

## Evidence and gaps

I read the README and the file list, not the interpreter. The README is direct about what is missing: no HTTP client, no sandbox for `bash`, no resuming a run, no streaming. On 10 December the author [posted](https://x.com/rakyll/status/2130849762224291952) that they are building a language "so agents cannot import crap". The post doesn't name it, so it may be Alang or something else. Alang's `load` takes only local paths, which fits that goal.
