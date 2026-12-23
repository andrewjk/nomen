# Nomen

This is the Visual Studio Code extension for [Nomen](https://github.com/andrewjk/nomen).

Nomen is a statically typed, memory-safe language.

Install the CLI first (`npm i -g nomen-lang`). The extension gets its language features from the CLI's language server, `nomen lsp`, which [other editors](https://github.com/andrewjk/nomen/blob/main/docs/EDITORS.md) can use too.

For `.nm` files you get:

- Syntax highlighting
- Errors and warnings as you type, or on save
- Hover information for variables, parameters, fields, functions and types
- Go to definition and find references, across your modules and the standard library
- Completion for struct, trait and enum members
- Formatting, and quick fixes for field-effect warnings
- Run and Audit links above `func main`

Nomen code looks something like this:

```nomen
import System

pub func main = () {
    Console.write_line("Hello, World!")
}
```
