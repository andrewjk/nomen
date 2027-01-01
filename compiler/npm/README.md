# Nomen CLI

The command-line tool for [Nomen](https://github.com/andrewjk/nomen), a statically typed, memory-safe language that compiles to native programs for macOS and Linux, and to JavaScript.

## Installation

Install it globally with npm or your preferred package manager:

```bash
npm i -g nomen-lang
```

It runs on macOS and Linux. On arm64 it needs nothing else to make native programs. On x64, and with `--arch c`, it needs `clang` on your `PATH`.

## Usage

Create a project and run it:

```bash
nomen init myapp
```

```bash
cd myapp && nomen run
```

Or run a single file:

```bash
nomen run --in path/to/program.nm
```

Nomen makes programs for 64-bit ARM itself. `--arch` picks another way:

```bash
nomen run --arch c         # through C, with your C compiler (always so on x64)
nomen run --arch js        # a JavaScript module, run with Node
```

`check`, `build`, `test`, `format` and `docs` are covered in the
[CLI reference](https://github.com/andrewjk/nomen/blob/main/docs/CLI.md).

## Editor Support

`nomen lsp` starts a language server with diagnostics, hover, go to definition,
references, completion, formatting and quick fixes. See
[editor setup](https://github.com/andrewjk/nomen/blob/main/docs/EDITORS.md) for
Neovim, Helix, Zed and others.
