# Interop: embedding and plugins (design draft)

> **The design, as it was made for 0.19.** The files and tests that this names were those of a compiler in TypeScript, and are
> gone. [SPEC.md](../SPEC.md) says what the language does now, and the compiler is in [`compiler/`](../compiler/README.md).

Status: proposal. Nothing under "Proposal" is built. The syntax and names there
are placeholders until a stage is agreed.

This covers three related questions:

1. **Embedding**: calling Nomen code from a program written in another language.
2. **Native plugins**: a running Nomen program loading more compiled Nomen code.
3. **Scripting**: running code the host doesn't trust, or that its author can't
   compile.

The first two share most of their work, and embedding comes first. The third is a
different problem, and native code doesn't solve it.

## Today

**Nomen can call C.** A `foreign func` maps to a C symbol of the same name (SPEC,
"Foreign Functions"). Parameters and results are scalars or `string`. Structs,
callbacks and variadic parameters are rejected. `#raw` blocks can call anything,
but they are per-backend code.

**C can't call Nomen in any supported way.**

- `nomen build` always links an executable. There is no library output.
- There is no way to export a function under a stable name, and no C header.
  Release C builds may make program functions `static`, and drop the ones that
  are inlined.
- Start-up work lives in `main`: file-scope statements and initializers that
  aren't valid C constants run as a prologue there.
- `panic` prints its message and calls `exit`, ending the host as well.

**Libraries are loaded at run time only inside `System`.** `Tls.nm` and
`CryptoOs.nm` load OpenSSL with `dlopen` in raw C. There is no public API.

**Inside one program, traits already do the plugin job.** A struct can own a
`mv Speaker` field or a `List<Speaker>` and take any type that conforms. That is
enough for dependency injection and for plugins chosen at compile time. The rest
of this document is about code that arrives later or from outside.

## Constraints

These come from how the compiler works now, and they shape the design.

### Owned strings can't cross between separately linked images

An "image" is one linked executable or shared library.

A string literal isn't copied to the heap. Its bytes sit in a literal section,
and every free skips pointers inside that section. Empty strings share one static
buffer that is skipped the same way. Both checks use addresses private to the
image (`C_STATIC_LIT_RUNTIME` and `C_EMPTY_STRING_RUNTIME` in `src/build.ts`).

So if a plugin returns `"cat"` as an owned string and the host frees it, the host
doesn't recognise the address and passes read-only memory to `free`. The same goes
for anything that owns strings, including most structs and collections.

**Rule: the image that created a value destroys it.** Strings are copied at the
boundary.

### Trait slots are numbered per program

Dispatch finds a method through the trait's slot number. `System` traits have
fixed slots, sorted by name, so separately compiled code agrees on them. A
program's own traits follow in declaration order (`trait_slot_names` in
`src/build_common/trait_slots.ts`). A host and a plugin that both declare or
import `Speaker` can give it different slots, and a call would then run the wrong
method.

### Each image has its own runtime

The worker pool, coroutine scheduler and I/O poller are globals. A plugin that
starts a task gets its own pool. Two consequences:

- **Unloading isn't safe.** The runtime registers `atexit` handlers and leaves
  worker threads running, all of them pointing into the library's code.
- **Two static Nomen libraries in one program would clash**, because runtime
  functions such as `__nomen_pool_submit` are ordinary global symbols.

### Calls from C arrive on the host's threads

A C callback that calls back into Nomen has no coroutine context (docs/ASYNC.md,
"FFI reentry"). Code that would park a coroutine has to block the thread instead.

## Proposal

### Stage 1: export functions and build a library

**Mark the function.** `export func` mirrors `foreign func`: the C symbol is the
declared name.

```
export func word_count = (string text, out int) {
    return text.split(" ").to_list().length
}
```

It is a keyword, not an attribute, because the compiler gives attributes no
meaning. An exported function is always emitted, never made `static` or dropped,
and can't be generic, overloaded or a method.

**Allow only types with an obvious C form.** The checker rejects anything else.

| Nomen                    | C                   | Who frees it                                  |
| ------------------------ | ------------------- | --------------------------------------------- |
| scalars                  | the same-size type  |                                               |
| `string` parameter       | `const char*`, size | The caller. Nomen borrows it for the call     |
| `string` result          | `nomen_string`      | The caller, with the library's free function  |
| `mv struct` or `class`   | opaque pointer      | The caller, with that type's destroy function |
| `out T ! E`              | status code         | See "Errors and panics"                       |
| collections, traits, ... | not allowed         |                                               |

Strings pass a length because a Nomen string can contain NUL bytes. A string
result is always a heap copy, even for a literal, so one free function works for
all of them.

**Add a library output.** `nomen build --lib-type static|shared` writes the
library and a `.h` file with the exported functions, handle types and free
functions. (`--lib` is taken: it names the `System` folder.) A library has no
`main`, and having one is an error.

**Make start-up explicit.** The header declares two functions, prefixed with the
package name so two libraries can coexist:

```c
int  words_init(void);      // runs file-scope initializers; safe to call twice
void words_shutdown(void);  // waits for tasks and stops the worker pool
```

**Hide everything else.** Only exported symbols are visible from a shared library.
For static libraries, the runtime's global symbols need a per-library prefix or
local linkage.

**Test it from C.** Each test builds a library, links a small C program against
it, and runs that under the audit runtime on both native backends.

### Stage 2: callbacks and host data

- **Function parameters.** Allow a capture-free `func` type in `foreign` and
  `export` signatures, passed as a C function pointer plus a `void*` context.
  Internally a func value is a pointer to a closure descriptor
  (docs/CLOSURE.md), so each direction needs a small adapter.
- **Opaque host pointers.** A distinct handle type, so a host pointer isn't passed
  around as a bare `uint64`.
- **Threads.** Define what a Nomen function may do on a host thread. The simple
  rule is that it runs like code outside any coroutine: waits block the thread.

### Stage 3: load native plugins

A plugin is a shared library built by stage 1. What's new is the loader and an
agreement about types.

**Interface package.** The host's plugin traits live in a package that both sides
import. Its traits need slots that don't depend on the rest of the program. The
likely fix is to give interface traits their own numbering, separate from the
program's.

**Entry point.** The plugin exports one known function that returns a trait value:

```
import EditorPlugin

export func plugin = (mv out Plugin) {
    return SpellCheck()
}
```

**Loading.**

```
const lib = Library.open("spellcheck.dylib")!
var Plugin p = lib.load<Plugin>()!
p.run(ref document)
```

**Version check.** The library carries the compiler version and a hash of the
interface package. `load` fails with an error if either differs. Nomen has no
stable ABI, so plugins must be rebuilt for each compiler release. Promising
stability is a separate decision, best left until the language settles.

**Ownership.** Destroying a trait value already goes through the conformer's own
table, so the plugin's code destroys the plugin's instance. Method arguments and
results are the hard part, because of the string rule above. Two options:

- **(a) Restrict interface traits** to types that are safe to pass: scalars, plain
  structs, borrowed strings and views, and other interface traits. Returned
  strings are copied by a generated wrapper.
- **(b) Share one runtime.** The host exports its runtime, and plugins link
  against that instead of carrying their own. Every free then goes through one
  allocator and one pool. The literal check would have to recognise every loaded
  image's section, which adds a cost to each string free.

Start with (a). It needs no change to how ordinary programs run.

**No unloading.** `Library` has no close. A loaded plugin stays until the process
exits.

### Stage 4: scripting (open)

This is what Lua is good at: it is small, starts instantly, needs no compiler, and
a host can limit what a script can reach. A native Nomen plugin has full access to
the process, and its author needs `clang`. Nomen's memory checks don't help here,
because `unsafe`, `#raw` and `foreign func` are all available to a plugin.

| Option                      | Sandboxed        | Cost                                                           |
| --------------------------- | ---------------- | -------------------------------------------------------------- |
| Plugins as child processes  | By the OS only   | Low. Needs a message format; calls are slow                    |
| Embed Lua through C         | Yes, with care   | Low to medium. Plugin authors write Lua, not Nomen             |
| WebAssembly target and host | Yes              | High. A new backend target, and a WebAssembly runtime to embed |
| Nomen interpreter           | Yes, if designed | High. Another backend to keep in step with the language        |

The first two need little or nothing from the compiler: child processes work
today, and embedding Lua becomes comfortable after stage 2. WebAssembly is the best
long-term fit if plugins should be written in Nomen. Don't start it without a real
use.

## Errors and panics

**Checked errors.** An exported `out T ! E` returns a status code: 0 for success,
otherwise the error case. The value comes back through an out pointer. The header
lists the cases as an enum.

**Panics.** There is no unwinding, so a panic can't return control to the host
safely: whatever the Nomen code owned would leak, and locks could stay held. Stage
1 keeps ending the process, but lets the host set a handler that sees the message
first:

```c
void words_on_panic(void (*handler)(const char *message, size_t length));
```

A host that must survive a plugin's panic has to run it in another process.
Catching panics would need unwinding in both native backends, which is out of
scope.

## Backends

- **C**: does stages 1 and 2 first. Linux shared libraries need `-fPIC`.
- **aarch64**: the exported function needs an adapter from the C calling
  convention, like the ones `foreign func` generates in the other direction.
  Whether the generated assembly can go into a Linux shared library hasn't been
  checked.
- **JS**: a separate, smaller question. An exported function would become an ES
  module export, and the ownership rules don't apply.

## Order of work

1. Stage 1 on C, then aarch64. Useful alone: it lets Nomen libraries be used from
   C, Swift, Python and anything else that can call C.
2. Stage 2, when a real embedding needs callbacks.
3. Stage 3, once interface trait slots and option (a) are settled.
4. Stage 4 only with a concrete use.

## Open questions

- Should exported names take a package prefix automatically, or stay exactly as
  written?
- Should `foreign func` accept opaque handles and lengths, so both directions
  share one type table?
- Is rebuilding plugins for every compiler release acceptable, or does stage 3
  wait for a stable ABI?
- Do plugins need to share the host's worker pool? If so, that favours option (b).
