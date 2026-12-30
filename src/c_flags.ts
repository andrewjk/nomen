/**
 * Flags every clang invocation that compiles GENERATED C (the C backend's
 * translation unit, the aarch64 backend's companion file, the prebuilt
 * System object) must pass, because the generated code relies on them for
 * Nomen semantics rather than for speed:
 *
 * - `-fwrapv`: Nomen integer arithmetic wraps on overflow (SPEC "Integer
 *   Overflow"), but signed overflow is undefined behaviour in C — at -O3
 *   clang folds and reorders on the assumption that it never happens (a
 *   wrapping LCG printed `-0` in a release build). `-fwrapv` defines it as
 *   two's-complement wrap. Signed `/` and `%` by -1 are still undefined in C
 *   even with `-fwrapv`; the C backend guards those itself (nomen_sdiv64 and
 *   friends in the prelude).
 */
export const C_SEMANTICS_FLAGS: readonly string[] = ["-fwrapv"];

/**
 * For a debug build's Objective-C sources. The cleanup that restores a caller's
 * place (library_call_places.ts) would otherwise allow for an exception, which
 * makes every program load libobjc. Generated code throws none.
 */
export const NO_OBJC_EXCEPTIONS = "-fno-objc-exceptions";

/** C_SEMANTICS_FLAGS joined for a shell command line (leading space). */
export const C_SEMANTICS_FLAGS_STR = C_SEMANTICS_FLAGS.map((f) => ` ${f}`).join("");
