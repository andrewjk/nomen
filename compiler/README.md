# The compiler, in Nomen

A port of the TypeScript compiler (`../src`, and the command line in `../cli`) to
Nomen. It has the same files, functions and passes, and writes the same output.
The TypeScript version is still the one that is released, and the one to change.

- `src/`: the port. Each file is where its TypeScript one is
  (`src/check/check_match_node.nm` is `../src/check/check_match_node.ts`).
  `src/runtime/` is what has no TypeScript file: the pools that nodes, types and
  records live in, text, regular expressions, files, and the command line.
- `tools/translate/`: writes `src/` from the TypeScript. **Don't edit `src/` by
  hand**: change the TypeScript, `tools/translate/overrides/` (functions written
  by hand instead of translated) or `tools/translate/runtime/`, then run
  `tools/dev/update_src.sh`.
- `tools/dev/`: scripts that build the port and compare it with the TypeScript
  version. They write to `build/work/`, which isn't in git.
- `DATA_MODEL.md`: what owns each kind of data. `IMPROVEMENTS.md`: what to do
  better once the port is the compiler. `GOTCHAS.md`: what went wrong while
  writing it, some of it worth adding to `NOMEN_AGENTS.md`.

## Building it

From the root of the repository:

```bash
bash compiler/tools/dev/bundle.sh
```

```bash
bash compiler/tools/dev/build.sh
```

The compiler is then `compiler/build/work/pall/compiler_o2`, and takes the same
commands as `nomen`. It needs a large stack: `ulimit -s 65520` first. The build
needs about 6.5 GB of memory with either version. `PORT=<binary>` builds it with
an earlier port, which takes less than half as long.

## Checking a change

1. `quick_list.sh`, then `compare.sh c`: about 200 programs, in a minute.
   `small.py` leaves out two backends, for a build with less memory.
2. Once per batch of changes: `compare.sh all <every file>`, then `self.sh`, in
   which the port builds itself, and that one builds itself again.

If a build goes far past the memory it usually takes, the source has an error:
the compiler then checks everything twice. `errors.mts` lists the errors after
one check.
