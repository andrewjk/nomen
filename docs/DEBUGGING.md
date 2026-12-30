# Debugging Nomen Programs

Nomen programs can be debugged at the source level: set breakpoints in `.nm`
files, step, look at the call stack and print locals, in lldb, gdb or VS Code.

## Quick start

```bash
nomen debug --in src/main.nm
```

`nomen debug` builds the program with debug info and starts `lldb` on the
binary. Anything after a bare `--` is passed to the program. From the lldb
prompt:

```
(lldb) breakpoint set --file main.nm --line 17
(lldb) run
(lldb) bt
(lldb) frame variable
(lldb) next
(lldb) step
(lldb) finish
```

Set `NOMEN_DEBUGGER=gdb` to start gdb (`gdb --args …`) instead.

You can also build and debug yourself. Debug info is **on by default** for
every non-release build, so `nomen build` is enough:

```bash
nomen build --in src/main.nm
lldb build/main
```

| Flags               | Debug info                                        |
| ------------------- | ------------------------------------------------- |
| (none)              | on                                                |
| `--release`         | off                                               |
| `--release --debug` | on, in an optimized build (expect jumpy stepping) |
| `--no-debug`        | off                                               |

A debug build compiles each generated source to an object file
(`build/main.o`, …) with `-g` and then links them, without running
`dsymutil`. On macOS the binary keeps a "debug map" pointing at those object
files and lldb reads the DWARF from them, so keep the `build/` folder
together. To get a standalone bundle (e.g. to debug on another machine), run
`dsymutil build/main`.

## What each backend emits

### C (`--arch c`)

Each statement gets a `#line N "/abs/path/file.nm"` directive, and the code is
compiled with `clang -g`, so clang's own DWARF points at the `.nm` source.
Because a statement often expands to several C lines, the directive is
repeated before every line of the expansion: all of it maps to that one `.nm`
line, and stepping never lands on an unrelated line. Generated runtime
helpers (string interpolation, the allocator shims…) map back to the
generated `.c`/`.m` file instead.

Locals keep their Nomen names in the C output, so `frame variable` and
`p total` work as written in the source, along with struct fields. A few
compiler temporaries (`_param_0`, `_mv_owns_…`) show up too.

C debug info is line-only: `#line` has no column, and the columns clang
would record are the generated C's, so the build passes
`-gno-column-info` rather than show a misleading caret.

### AArch64 (the default on macOS)

The assembly carries:

- `.file`/`.loc` directives at each statement, so the assembler builds a
  DWARF line table pointing at the `.nm` files.
- CFI (`.cfi_startproc` … `.cfi_endproc`) from a simulation of each
  function's frame along its instructions and branches, so lldb can unwind
  through Nomen frames and the runtime's assembly routines (`bt`,
  `finish`, `up`) at every instruction: in the prologue, the epilogue, and
  on fast paths taken before a frame exists.
- A DWARF 4 compile unit with one `DW_TAG_subprogram` per function and a
  `DW_TAG_variable`/`DW_TAG_formal_parameter` per local and parameter. Each
  variable gets a location list built at statement granularity: at every
  statement start the compiler records whether the variable is in a
  register (from the register allocator) or in its `[x29, #offset]` frame
  slot. So `frame variable` reads the right place even while a loop keeps
  the value in a register.
- Types: integers, floats, `bool`, `char`, `string` (shown as
  `{ptr, len}`), value structs (parameters too, and `ref` bindings),
  fixed-length arrays (`{length, items}`), heap arrays (their elements,
  as many as the array holds, like a C variable-length array), tuples
  (`[int, string]` with fields `_0`, `_1`, …), `view`s, nullables
  (`{value, has}`), plain enums (by case name), enums with payloads (the
  tag plus each case's fields), generic containers such as `List<T>` and
  `Map<K, V>`, and class and trait handles (as pointers).
- Lexical blocks: a variable declared inside a loop or an `if` is only in
  scope there, and two blocks' same-named locals are separate variables.
- ELF sections and `.L` temporaries when building for Linux.

In debug builds the AArch64 backend does not inline Nomen functions, so a
breakpoint inside a small function still hits and the frame shows in `bt`.
It also skips the optional assembly passes (the ones `NOMEN_ASM_SKIP=all`
turns off), which would otherwise move variables between stack slots and
registers after their locations were recorded. The code is the plain
emitted form, the backend's `-O0`. A `--release --debug` build keeps the
passes, so its line info is right but some variables may show stale
values.

A heap-array parameter is listed with the locals rather than in the
`bt` argument list: lldb only resolves a parameter's run-time length the
first time it shows the type. What isn't covered yet is listed in
[FOLLOWUP.md](../FOLLOWUP.md).

### JavaScript (`--arch js`)

A debug build writes `build/main.mjs.map` next to the module (and a
`//# sourceMappingURL` comment), mapping each statement back to its `.nm`
line, and each call inside it to its own column, so column breakpoints and
"step into" reach every call of a statement. `nomen debug --arch js` runs
`node --inspect-brk --enable-source-maps build/main.mjs`: open
`chrome://inspect`, or attach VS Code, and the `.nm` files show up as
sources. Variables keep their Nomen names in the JS output.

## Where a panic happened

A panic prints its file and line after the message, in every build. For a panic
inside the System library the useful line is the caller's, which a debug build
works out (`src/build_common/library_call_places.ts`):

- **C** notes the place of each library call in a thread-local variable, and each
  user function puts the old one back as it returns.
- **AArch64** keeps a table of the return addresses of the user's calls. A panic
  walks the stack with the unwind records and prints the first it finds there.
- **JavaScript** notes the place around each library call.

## VS Code

The Nomen extension lets you set breakpoints in `.nm` files and adds launch
configuration snippets (**Run → Add Configuration… → Nomen: Debug**). Native
debugging uses the [CodeLLDB](https://marketplace.visualstudio.com/items?itemName=vadimcn.vscode-lldb)
extension, and the JS backend uses VS Code's built-in Node debugger.

Copy the templates from the extension's `debug/` folder
([`launch.json`](../vscode/debug/launch.json),
[`tasks.json`](../vscode/debug/tasks.json)) into your project's
`.vscode/` folder, or write them by hand:

```jsonc
// .vscode/launch.json
{
	"version": "0.2.0",
	"configurations": [
		{
			"name": "Debug Nomen (native)",
			"type": "lldb",
			"request": "launch",
			"preLaunchTask": "nomen: build",
			"program": "${workspaceFolder}/build/main",
			"cwd": "${workspaceFolder}",
		},
	],
}
```

```jsonc
// .vscode/tasks.json
{
	"version": "2.0.0",
	"tasks": [
		{
			"label": "nomen: build",
			"type": "shell",
			"command": "nomen",
			"args": ["build"],
			"problemMatcher": [],
		},
	],
}
```

The program path is `build/<entry name>`, which is `build/main` for a project
made by `nomen init`. Add `"--arch", "c"` to the task's args to debug the C
backend.

## Debugging tests

`nomen test` builds without debug info, so the suite stays fast. Pass
`--debug` to build each harness with it; a failing file then names its
binary:

```bash
nomen test --debug --filter math
lldb build/test/math.test
```

Test functions keep their names, so `breakpoint set --name test_add` stops
in a test.

## Troubleshooting

- **Breakpoint has no locations.** Check the build had debug info (no
  `--release` and no `--no-debug`), and that the `build/*.o` object files
  are still next to the binary. Use the file name only (`--file main.nm`) or the absolute path;
  the line table stores absolute paths.
- **A variable shows `<variable not available>`.** The variable has no
  location at that point: it hasn't been declared yet, or its type isn't
  described yet (see above). In a `--release --debug` C build, clang's
  `-O2` may also have optimized it away.
- **Stepping in `--release --debug` jumps around.** Optimized code reorders
  and merges statements; debug a non-release build for exact stepping.
