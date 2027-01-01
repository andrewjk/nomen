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

| Flags               | Debug info                                     |
| ------------------- | ---------------------------------------------- |
| (none)              | on                                             |
| `--release`         | off                                            |
| `--release --debug` | which line each part is from, but no variables |
| `--no-debug`        | off                                            |

The debug info is in the program itself, so there are no other files to keep. With `--arch c` on macOS it is in
`build/main.dSYM`, next to the program.

In a debug build each statement is written as it stands, without the passes that make a program faster, and no function is put
into another. So every line can be stepped to, a breakpoint in a small function is hit, and a variable can be seen from where it is
declared to the end of its block. Lists, text, structs, enums and nullables are shown with what is in them.

With `--release --debug` the code is as fast as with `--release`. A debugger or a profiler sees which line each part is from, also
where one function was put into another, but not the variables.

With `--arch js`, `nomen debug` runs `node --inspect-brk` on the module. There are no source maps.

## Where a panic happened

A panic prints its file and line after the message, in every build. For one inside the System library that is the line of yours
that called it.

## VS Code

The Nomen extension lets you set breakpoints in `.nm` files and adds launch
configuration snippets (**Run → Add Configuration… → Nomen: Debug**). It uses the [CodeLLDB](https://marketplace.visualstudio.com/items?itemName=vadimcn.vscode-lldb)
extension.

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
made by `nomen init`. Add `"--arch", "c"` to the task's args to debug
the program made through C.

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

- **Breakpoint has no locations.** Check that the build had debug info (no `--release` and no `--no-debug`). Use the file name only
  (`--file main.nm`) or the absolute path.
- **A variable isn't listed.** It hasn't been declared yet at that line, or the build was made with `--release`.
