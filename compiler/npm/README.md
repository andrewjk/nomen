# Nomen CLI

The command-line tool for [Nomen](https://github.com/andrewjk/nomen), a statically typed, memory-safe language that compiles to C, AArch64 assembly and JavaScript.

## Installation

Install it globally with npm or your preferred package manager:

```bash
npm i -g nomen-lang
```

Building native programs also needs `clang` on your `PATH`.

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

Choose a backend with `--arch`:

```bash
nomen run --arch aarch64   # AArch64 assembly (default, macOS only)
nomen run --arch c         # C
nomen run --arch js        # JavaScript, run with Node
```

`check`, `build`, `test`, `format` and `docs` are covered in the
[CLI reference](https://github.com/andrewjk/nomen/blob/main/docs/CLI.md).

## Editor Support

`nomen lsp` starts a language server with diagnostics, hover, go to definition,
references, completion, formatting and quick fixes. See
[editor setup](https://github.com/andrewjk/nomen/blob/main/docs/EDITORS.md) for
Neovim, Helix, Zed and others.
