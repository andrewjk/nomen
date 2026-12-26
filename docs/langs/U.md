# U

U is a dense language, with single-letter keywords, that compiles to C. Annotations such as `+M` (mutable), `+R` (reference counted) and `-E` (no side effects) are meant to be both safety rules and hints to the optimizer. It is aimed at AI agents writing code, and at moving existing PHP and JavaScript programs to native binaries through translators. It has a large standard library, a web server ported from PHP, and AI inference code. The compiler is version 0.1.0.

Repos: [ULanguageOrg](https://github.com/ULanguageOrg) · Site: [ulanguage.org](https://ulanguage.org) · 0 stars · published 2026-12-24 (`webserver` dates from 2026-07-31) · no licence listed on the compiler repository · compiler written in Python, with a version translated to U · read at compiler `39988c4`, docs `d63e0cf`, stdlib `a877419`

Every repository was pushed the day before I read it, so all of this may change quickly. [compiler](https://github.com/ULanguageOrg/compiler) has code. [selfhost](https://github.com/ULanguageOrg/selfhost) is empty, though the compiler repository has a `selfhost/` folder with the translated source.

## How it differs from Nomen

| Area                | U                                                                                | Nomen                                              |
| ------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------- |
| Look                | One-letter keywords (`f`, `d`, `r =>`), modifiers after types, tabs required     | Words and braces                                   |
| Loops               | No `for` or `while`; `.on()` over ranges and lists, where returning `true` stops | `for … of`, `while`                                |
| Lists               | Start at 1; `-1` is the last; bad indexes are meant to trap                      | Start at 0; bounds proved at compile time          |
| Memory              | Stack by default, reference counting with `+R`, arenas per request in the server | Single ownership                                   |
| Mutation            | Read-only by default, and that reaches everything inside a value                 | `const`, and by-value or `ref` parameters          |
| Shared mutable data | A policy on the type: `+M(Mutex)`, `+M(Actor)`, `+M(MVCC)`                       | `Locked<T>`, `Mutex<T>`, channels                  |
| Integers            | Signed overflow traps, unsigned wraps                                            | Wraps                                              |
| Division            | `7/3` gives a rational number                                                    | Integer division, with the divisor proved non-zero |
| Side effects        | `-E` marks a function as having none                                             | Not tracked                                        |
| Text formats        | Typed templates for HTML, SQL, CSS and others                                    | Plain strings                                      |

**Density is the main difference.** U treats short source as good for models. Its primer needs a list of mistakes that models make with it, starting with `? :` for `? !`. [ULTRA.md](ULTRA.md) already argues against syntax chosen for token count, and U is a good example of the cost to a human reader.

**Its status pages are frank.** The [feature matrix](https://github.com/ULanguageOrg/docs/blob/main/FEATURE_MATRIX.html) marks each feature as working, simplified or placeholder, with the test behind it. [RESULTS.md](https://github.com/ULanguageOrg/docs/blob/main/RESULTS.md) withdraws earlier figures by name. The home page is more confident than either.

## A taste

From the compiler's [errors example](https://github.com/ULanguageOrg/compiler/blob/main/U/compiler/examples/errors.u):

```u
d TooBig
	value: I = 0

f checked(nn: I) -> I ! TooBig
	nn <= 100 | x TooBig(value: nn)
	r => nn
```

`-> I ! TooBig` is very close to Nomen's `out int ! TooBig`. `x` throws.

## Worth adapting

1. **Text types that can't be built from raw strings (small in the library, large in the language).** In U, `` HTML`<p>{{name}}</p>` `` makes an `HTML` value, not a string. A string put into it is escaped; another `HTML` value is not. SQL works the same way, with values sent as parameters. There is meant to be no other way to make either type, so forgetting to escape becomes a type error.

   The HTML check looks at position, too. I read it in [the linter](https://github.com/ULanguageOrg/compiler/blob/main/U/compiler/u2c/linter.py): a string inside `<script>` or an `on…` attribute is refused, because escaping doesn't make those safe. It isn't complete: a plain string is still allowed in `href`, where a `javascript:` address would pass, and a slot whose type the checker can't work out is skipped.

   Nomen has an HTTP server and string interpolation, and no HTML escaping that I could find in the library. Someone writing a small web page will interpolate user text straight into it. Two steps:

   - **Now:** an `Html` type in `System::Text` with a private constructor and methods such as `raw(literal)`, `text(value)` and `element(...)`. `Process` already takes this approach by passing arguments as a list and never using a shell.
   - **Later:** let a function receive an interpolated literal as its fixed pieces and its values, separately. Then `Html.of("<p>\{name}</p>")` could escape for itself _(proposed; not valid today)_. The same hook would serve SQL, URLs and log messages. It touches the parser, the checker and both native backends, so wait until there is a second user for it.

2. **Say how each feature is known to work (small).** U's matrix separates "a test runs this" from "the code exists". Nomen's SPEC tests give it this information for free. Known gaps are written as failing tests with a `SPEC gap` comment, and other limits are in [FOLLOWUP.md](../../FOLLOWUP.md). A short generated page of known gaps would help users who read only SPEC. It pairs with the guarantees page in [VX.md](VX.md), item 3.

Two ideas arrive here in another form and don't need a second write-up. Limiting what a dependency may do is [BLOOD.md](BLOOD.md) item 5; U adds that a module can never pass on more than it was given. A checked "no side effects" marker is covered by the evidence on effects in ULTRA.md.

## Not worth adapting

- **One-letter keywords and stacked modifiers.** `[I +V] +R` has to be decoded.
- **`.on()` as the only loop**, with `true`, `false` and `none` meaning stop, drop and continue. Ordinary loops say this better.
- **Lists starting at 1**, over C code that starts at 0. U's own notes warn that a mistake at that boundary returns wrong data without crashing.
- **Division giving a rational.** A surprise in the most common operator, and it costs time in ordinary code.
- **Translating PHP and JavaScript.** A project of its own. RESULTS.md shows how much work sits between "the parser accepts it" and "it runs".
- **A concurrency policy on every type.** Nomen's `Locked<T>` gives the common case as a plain library type.
- **HTML in a web view as the GUI.** U's `GUI.u` is a design draft. Nomen already has native controls.

## Evidence and gaps

Read: the site's home page, U-primer, the openings of FEATURES, RESULTS, NEXT_STEPS and HARDENING_BOUNDARY, part of the feature matrix, the HTML checks in the linter, two examples, `GUI.u`, and the HTML and SQL library files. I ran nothing. The compiler repository includes a prebuilt binary, which I didn't download or open.

- The home page claims 104,000 requests per second for the server and 7 to 27 times PHP's speed for a small translated application. I found no independent measurement.
- The site says that models write correct U first time. I found no study behind it, unlike [Thera's](THERA.md).
- RESULTS.md says that 98.7% of 550 Qbix files pass the front end alone, with references between files left out. It then corrects its own whole-project figure: after imports were added, one framework went from 1 error to 828.
- FEATURES.md, dated 2026-10-04, says the C output isn't deterministic, that fibers had no tests, and that its own status words were already out of date. Some of this may be fixed.
- `SQL.u` describes checking queries against a schema at compile time, but the hooks I read there have empty bodies. The compiler may do some of it elsewhere.
