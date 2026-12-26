# Sloppy

Sloppy is a small, statically typed, compiled language for making games. It has Python-like indentation, almost no required type annotations, and a large built-in game library. One command compiles and runs a file, `sloppy watch` reloads a running game as you save, and a web build is a single HTML page. It targets Linux (x86-64 and arm64), Windows x64, Apple silicon Macs and WebAssembly, and it is self-hosted with no external assembler or linker. The overall language is pre-1.0, with a declared stable subset.

Repo: [david-andrew/sloppy-lang](https://github.com/david-andrew/sloppy-lang) · Site: [sloppy-lang.org](https://sloppy-lang.org) · 0 stars · created 2026-10-08, last push 2026-12-14 · MIT · written in Sloppy with a C bootstrap compiler (GitHub labels it Python) · read at `0ce98f0` (0.47.1)

## How it differs from Nomen

| Area                   | Sloppy                                                                                              | Nomen                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Memory                 | Every ordinary type is a value. Arrays, strings and maps are reference counted and copied on write. | Single ownership; copies of owning values are spelled                    |
| Files, textures, tasks | Copyable handles that share one resource. The programmer closes each once.                          | `mv struct` with `#destroy`, moved or borrowed                           |
| Parameters             | Read-only borrow; `mut` writes to the caller, with no marker at the call                            | Read-only borrow; `ref` marked on both sides                             |
| Bounds                 | Checked at run time, in release too                                                                 | Proved at compile time                                                   |
| Errors                 | Union returns (`int \| ParseError`), `?`                                                            | `T ! E`, `!`, `!!`                                                       |
| Types on functions     | Optional; an untyped parameter makes the function generic                                           | Required, apart from lambdas and inferred returns                        |
| Calls                  | `x.f(y)` is `f(x, y)` for any function; `f(1, _)` is partial application                            | Methods and `extend`                                                     |
| Arrays                 | Elementwise operators (`a .* b .+ 1`), 2-D arrays, `soa` storage                                    | Explicit loops, which the optimizer may vectorize                        |
| Graphics               | 2D and 3D on Vulkan, Metal, OpenGL, WebGL or a software renderer; shaders written in Sloppy         | Native AppKit controls, and `Canvas` for custom drawing                  |
| Build                  | Whole program every time, no cache                                                                  | Parse and check from scratch; the System library's object code is cached |

**It optimizes for time to first result.** There is no project file, no `main` and no annotations, and a window needs only `update` and `draw`. Its library is what makes that work: input, sound, fonts, sprites, networking and saving are all there. Nomen asks for more on each line and gives more guarantees back.

**Ordinary values are safe; resources are not.** The guide is direct about it: copying a `File` or `Texture` copies the handle, you must free it once, and you mustn't use an alias afterwards. That is the case Nomen's `mv struct` handles, and a game holds many such handles.

## A taste

Adapted from the README:

```python
pos = vec2(400, 300)

update = (dt: f64):
    if key_down(.right): pos.x += 300 * dt

draw = ():
    clear(rgb(0.08, 0.08, 0.12))
    circle(pos, 24, rgb(1.0, 0.6, 0.2))
```

That is a complete program. Nomen's nearest equivalent is an app struct on `Window.run` with a `Canvas`, on macOS only.

## Worth adapting

1. **Warn when a change goes to a copy nobody reads (small).** Sloppy warns when a variable is given a copy of another place, then changed, and never read again. The warning says where the copy came from and how to change the original. Nomen has the same trap with copyable structs. This passes `nomen check` with no warning on the current source _(ran)_:

   ```nomen
   var pts = List<Point>()
   pts.push(Point(1, 2))
   var p = pts.at(0)
   p.x = 9            // changes a copy; pts is untouched
   ```

   The fix to suggest is `ref p = pts.at(0)`, or `pts.set(…)`. The checker already tracks "never used" and "never changed", so this is a third rule beside them in `src/check/warnings.ts`: written, and not read after the last write. It should be limited to copies of a field or an element, to keep false alarms down.

2. **Run a GUI program from a script (medium).** Environment variables drive any Sloppy game with nobody at the keyboard. `SLOPPY_INPUT="10:enter+ 12:enter-"` presses keys at given frames, `SLOPPY_FRAMES` stops it, and `SLOPPY_SCREENSHOT` saves a frame, with the clock stepping exactly 1/60 s. Its agents and tests both use that.

   [GUI.md](../GUI.md) says rendering "cannot be verified headlessly" and leaves native controls to a manual look. `Canvas` already draws into an offscreen bitmap that tests read with `pixel()`. A debug-build hook in `Window.run` that reads a script, posts the matching `NSEvent`s and writes the window to a PNG would cover the demos. The clock would come from the virtual time in [BLOOD.md](BLOOD.md) item 2. A real window server is still needed for AppKit, so this suits a Mac runner rather than any CI machine.

3. **Test the mistakes newcomers make (small, ongoing).** Its roadmap describes 130 snippets written as someone from Python, C, JavaScript, Go or Rust would write them, each with a test that the error says what to write instead. Nomen has the same idea in `test/foreign_idioms.test.ts`, with about ten cases (`fn`, `let mut`, `? :`, `++`, `nil` and so on). Growing that list is cheap, and [ULTRA.md](ULTRA.md) item 3 (measuring how agents do) would say which to add first.

4. **A page that says what is stable (small).** [STABLE.md](https://github.com/david-andrew/sloppy-lang/blob/master/docs/STABLE.md) lists the contracts that won't break without a major version, and what isn't covered. Nomen makes breaking changes often and says so well in its changelog. A short list of the parts considered settled would help anyone deciding whether to build on it. It would pair with the API check in [SWEAT.md](SWEAT.md), item 3.

5. **A single-file web page from the JavaScript backend (medium).** `sloppy build --target wasm` writes one HTML file to share, even for a game. Nomen's JavaScript output runs under Node, and the site runs it in the browser. A `nomen build --arch js --html` for console-style programs is a small step. A `Canvas` that draws to an HTML canvas would make small games and visual demos possible off macOS, and is most of the work. The backend's string and concurrency differences ([FOLLOWUP.md](../../FOLLOWUP.md)) still apply.

## Not worth adapting

- **Hot reload.** It is Sloppy's best feature, and the rules are well thought out: new code between frames, globals kept, struct layouts converted by field name. It relies on program state being plain globals and values. Nomen's state is owned, may hold borrows and closures, and lives on the stack of `main`. ULTRA.md rejected live updates for the same reason. `--watch`, which restarts, is the right level.
- **Copy on write.** It needs reference counts and hides copies.
- **Untyped parameters as generics.** Errors then appear inside the callee. Nomen is heading the other way, towards bounds on function type parameters.
- **Any function as a method, and partial application with `_`.** Two more ways to write a call. A lambda does the second.
- **Elementwise operators.** They earn their place in numeric code. Nomen can add functions over arrays first, if someone needs them.
- **A built-in game library.** The scope is enormous: 3D, audio, netplay, five renderers. If games matter to Nomen, start with a separate package that wraps an existing C library, which would test [INTEROP.md](../INTEROP.md) usefully.

`soa Particle[]` stores one array per field behind the normal array syntax. Nomen's SPEC already generates a struct of arrays with `@soa` and a file-scope `#for`, which gets the layout without a language feature, though the caller works with columns.

## Evidence and gaps

Read: README, the value, reload, layout and game-testing sections of [LANGUAGE.md](https://github.com/david-andrew/sloppy-lang/blob/master/docs/LANGUAGE.md), and the opening parts of STABLE, [REPORT](https://github.com/david-andrew/sloppy-lang/blob/master/docs/REPORT.md), GRAPHICS, ROADMAP and the changelog. I ran none of it.

- REPORT.md gives release builds at 1.24 times the time of `gcc -O2` over five small programs, and about 278,000 lines per second for debug compiles. The README's text says about 1.5 times. Both are its own figures, from one machine in October.
- The roadmap describes v0.7.0, so parts of it lag the 0.47.1 changelog.
- Reload is documented for Linux and Windows only.
- The software renderer and its comparison with the GPU are a good testing idea I didn't look into further.
