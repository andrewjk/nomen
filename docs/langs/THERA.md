# Thera

Thera is a statically typed scripting language for command-line tools and automation, designed around how language models read and write code. It has garbage collection, no exceptions, no null and no macros. Programs compile to bytecode and run on an interpreter written in Rust, and the compiler, formatter, linter and language server are themselves Thera programs. A native-code JIT is planned. It is a working small language: it compiles itself and its standard library.

Repo: [thera-lang/thera](https://github.com/thera-lang/thera) · 4 stars · created 2026-07-21, last push 2026-12-14 · no licence listed · written in Thera (compiler) and Rust (runtime) · read at `f2e29db`

## How it differs from Nomen

| Area              | Thera                                                            | Nomen                                                  |
| ----------------- | ---------------------------------------------------------------- | ------------------------------------------------------ |
| Runs as           | Bytecode on an interpreter                                       | Native code, or JavaScript                             |
| Memory            | Mark-and-sweep garbage collector                                 | Single ownership                                       |
| Concurrency       | Fibers on one thread, so no data races or locks                  | Threads and coroutines, with ownership checks          |
| Errors            | `Result<T, E>`, `?`, and `throw` as sugar for returning an `Err` | `T ! E`, `!`, `!!`                                     |
| Absence           | `Option<T>`                                                      | `T?`, tracked by the checker                           |
| Generics          | Bounds on functions and types; erased at run time                | Specialized per type; bounds on struct parameters only |
| Compile-time code | None, on principle                                               | `#if`, `#for`, reflection, derives                     |
| Diagnostics       | One line each, `path:line:col: message`                          | Several lines, with the source shown and a link        |
| Aliasing          | Shared references to mutable objects                             | `ref` and `view` with exclusivity rules                |

**It makes many of the same choices for a different job.** Immutable by default, errors as values, no function colouring, dropped results rejected, one formatter, and a large standard library are all shared. Thera then gives up native speed and memory control to stay small.

**It measured its main claim, and published the answer.** See item 3.

## A taste

```thera
fn read_port(args: Args) -> Result<Int, Error> {
    let Some(arg) = args.positional(0) else {
        throw error('usage: serve <port>');
    };
    let Some(port) = arg.to_int() else {
        throw error('port must be a number');
    };
    return port;
}
```

In Nomen, `?? return .fail(...)` after the nullable covers the same need in one line.

## Worth adapting

1. **Say the right name when someone guesses a method (small).** Thera keeps [a table of wrong guesses](https://github.com/thera-lang/thera/blob/main/pkgs/cli/checker/hints.thera), such as `List.append`, `String.upper` and `Map.contains_key`, each with the Thera form. An entry needs evidence that people make that guess, and a test compiles every suggestion so none goes stale. A nearest-spelling match is planned for the rest.

   Nomen gives no help here. I ran `nomen check` on `xs.append(3)`, `xs.size()`, `"abc".upper()` and `Console.print("x")`. Each said only `Function not found: List.append`, and so on. The place is the `function_not_found` error: look in a small table, then list the closest members of the type. This extends `test/foreign_idioms.test.ts`, which covers syntax, to the library. It may be the best return for effort in this group of languages, because agents guess names constantly.

2. **Compile the examples in the library's doc comments (small).** `thera check` compiles every code block in a doc comment. A block opts out with a visible tag (`no_check`), so readers can see that it wasn't checked. Checking the standard library found seven broken examples that had passed review.

   Nomen's tests already do this for README and SPEC (`test/docs_fences.ts`), but not for `core/System`. I tried it with a rough wrapper that adds the file's own namespace import: 43 of 59 blocks passed. Nearly all of the other 16 use a name the example never defines, such as `work()` or `req`. A couple need an import they don't mention. I found no wrong API. So the clean-up is small, and the check would keep it that way. `nomen check` could later do the same for users' own packages.

3. **Use their study design for measuring agents (medium).** [The results](https://github.com/thera-lang/thera/blob/main/docs/agent-productivity-results.md) cover six tasks, three models and three languages, with two runs each. Every model got the same short guide and a practice exercise first. Thera and Go passed all 36 runs and Python 34. But Thera took about 1.4 to 2 times Python's generated tokens and 1.2 to 1.5 times Go's. The authors conclude that they have not shown an advantage.

   Two lessons apply to [ULTRA.md](ULTRA.md) item 3. Easy tasks all pass, so measure effort as well as success. And expect a new language to cost more than a familiar one, so compare Nomen with itself: the same tasks before and after a change to the diagnostics or to [NOMEN_AGENTS.md](../../NOMEN_AGENTS.md).

4. **JSON errors that say where (medium).** Thera's decoder reports failures such as `expected string at $.content[2].text, got number`. Nomen's `json_decode_into` returns nothing. The SPEC says that a value of the wrong type is skipped and leaves the default. That suits loose input, but a caller can't tell a missing field from a bad one. A second function that returns an error with the path, and rejects missing or mistyped fields, would fit the errors-as-values design. The reflection walk already knows each field name, so the path costs nothing until something fails.

## Not worth adapting

- **`throw`.** It means "return an error", which `.fail` says without suggesting an exception.
- **`let … else`.** Nomen's `?? return` and null tracking cover it, without a new pattern form.
- **Single-threaded fibers.** They remove data races by removing parallelism.
- **No compile-time code.** Thera writes JSON codecs by hand or by generator as a result. Nomen's derives are better.
- **One-line diagnostics as the only form.** Easy to parse, but Nomen's source excerpts and links help people. A `--json` or short form for tools would be the way to serve both.
- **Labels owed at the call site** (`named`). Nomen's named arguments are optional, and a label can be added whenever it helps.

## Evidence and gaps

Read: README, the error handling, testing and tool sections of [language.md](https://github.com/thera-lang/thera/blob/main/docs/language.md), most of [documentation.md](https://github.com/thera-lang/thera/blob/main/docs/documentation.md), the study results, the hints table, and the openings of the roadmap, API access and typed JSON documents. I ran none of Thera.

- The study's harness and raw data are in a repository that hasn't been published, so its figures can't be checked. The authors rate their own confidence in wider conclusions as low.
- Running doc examples, rather than just compiling them, is paused.
- The JIT is planned, not built, and I found no speed figures.
- The README lists TLS as future work, while the roadmap says it has landed.
