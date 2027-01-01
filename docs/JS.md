# JavaScript

```bash
nomen run --arch js            # build/main.mjs, run with Node
nomen build --arch js          # only build/main.mjs
```

The module has the program as WebAssembly, and what it needs around it. So whole numbers, text, memory and what is freed are the
same as in a native program, and nothing is left to JavaScript's own numbers or garbage collector. It needs no other files.

Tasks take turns on one thread. One that waits is suspended, which needs WebAssembly with Promise Integration: Node 25 or later, or
a recent browser.

What isn't there: sockets and TLS, and starting processes in a browser. `System::Controls` only works on macOS. There are no source
maps.

## In a page

Importing the module runs the program. Its `ended` is a promise of the exit code. If `globalThis.__nomen_write(fd, bytes)` is there
before that, it gets what the program prints, with `fd` 1 for output and 2 for errors, and otherwise the console does.
