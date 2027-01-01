# Generics

> **The design, as it was made for 0.19.** The files and tests that this names were those of a compiler in TypeScript, and are
> gone. [SPEC.md](../SPEC.md) says what the language does now, and the compiler is in [`compiler/`](../compiler/README.md).

Nomen has three kinds of generics — generic **structs** (`struct List<T>`),
generic **traits** (`trait Viewable<T>`), and generic **free functions**
(`func unwrap<T>`) — all resolved at compile time. There are no virtual
generic calls and no runtime type reification.

This document describes how generics are implemented. For the user-facing
surface, see the "Generics" section of [README.md](README.md) and the
"Generic Structs" section of [SPEC.md](SPEC.md); for the storage model that
underpins type erasure, see the "Generic Containers" section of
[MEMORY.md](MEMORY.md).

## Strategy

Generics are implemented as **compile-time monomorphization with type-erased
storage**:

- **Type erasure.** On aarch64 every value — `int`, pointer, class reference,
  enum, struct by value — occupies 8 bytes (see [MEMORY.md](MEMORY.md)).
  Inside a generic body, `T` is therefore a compile-time concept only: every
  `T` slot is 8 bytes, and the generated code never specializes layout. The
  core containers exploit this directly — `List<T>` stores items via
  `Buffer.store_int` / `Buffer.load_int`, so a single `List.push` body serves
  every `T`.
- **Monomorphization for distinct symbols.** What _does_ require specialization
  is producing distinct C / asm symbols. Each instantiation of a generic
  struct spawns a mangled clone (`List<int>` → `List_int`) that owns its own
  `_init` / methods. This is necessary, not optional: the C linker needs one
  symbol per layout, and field/method codegen needs to resolve `T` to a
  concrete name. Memoization ensures each distinct instantiation is emitted
  exactly once.
- **No layout / dispatch specialization.** The mangled clone shares the
  generic body verbatim (with `T` textually substituted); it is not
  re-optimized per `T`. Vtable dispatch on a generic trait is keyed by the
  trait _name_, so type arguments don't affect vtable layout — a generic
  trait dispatches exactly like its non-generic counterpart.

The result is a single, simple model: the check phase synthesizes concrete
clones into the AST, and the build phase treats them as ordinary structs and
functions. Neither backend has a "generics" code path.

## Declaration sites

Type parameters are declared in angle brackets after the name. Only struct
type parameters may carry trait bounds.

```nomen
struct List<T> { ... }              // generic struct
struct Map<K, V: Hashable> { ... }  // two params, one bounded
trait Viewable<T> { ... }           // generic trait (no bounds allowed)
func unwrap<T> = (Box<T> box, out T) { ... }   // generic free function
```

Parsing is split across `src/parse/`:

| Construct              | Parser                        | Notes                                                                                    |
| ---------------------- | ----------------------------- | ---------------------------------------------------------------------------------------- |
| Struct `<T: Bound>`    | `src/parse/parse_struct.ts`   | `:` then `+`-separated trait names. `type_params` and `type_param_bounds` stay parallel. |
| Struct `: Trait<Args>` | `src/parse/parse_struct.ts`   | Conformance args parsed into the parallel `trait_args` array.                            |
| Trait `<T>`            | `src/parse/parse_trait.ts`    | No bounds supported on trait type params.                                                |
| Function `<T: Bound>`  | `src/parse/parse_function.ts` | The same helper as structs (`parse/utils/parse_type_params.ts`).                         |
| Type-args at use sites | `src/parse/parse_type.ts`     | `List<int>`, `Map<string, int>`. `Array<T>` is rewritten to the internal array form.     |

### The `>>` tokenizer problem

The tokenizer greedily matches `>>` and `>>>` as shift operators, so nested
generics like `Greetable<Wrap<int>>` lex as a single `>>`. The shared helper
`src/parse/utils/expect_close_angle.ts` peels one angle off a `>>`/`>>>` token
in place — leaving the remaining `>` behind for the next close. It is only
called at known generic-close positions, so genuine shift operators are
unaffected.

### Generic arguments in expression context

In declarations, `<` unambiguously opens a type-argument list. In expression
context, `<` is also the comparison operator. `try_parse_generic_args` in
`src/parse/parse_expression.ts` resolves the ambiguity by **speculative
parsing with full state rollback**: it saves the token index, values, and
error count, attempts to parse `<Type, ...>`, and on any failure (or if the
closing `>` isn't immediately followed by `(` or `.`) rewinds and treats `<`
as comparison. A successful parse requires a follow token of `(` (constructor
call) or `.` (static method on a generic type), which is what distinguishes
`Box<int>(42)` from `a < b`. A cheap lookahead gate skips the attempt before
any parse work when the token after `<` cannot open a type — every type
starts word-shaped (a name, or the `view`/`ref`/`ptr` markers) or with `[`
(a tuple / anonymous enum), so a literal or operator follower is always a
comparison operand.

## Type checking

`CheckStatus.type_params: string[]` is the scope stack of currently-unbound
type-parameter names. `check_struct_node` and `check_trait_node` push the
declared params while checking the body and pop them on exit, so references
to `T` inside a generic body resolve as ordinary types.

```typescript
// src/check/CheckStatus.ts
type_params: string[]   // e.g. ["T"] while inside `struct List<T>`
```

### Bare generic references

A generic type used without arguments is rejected unless every one of its
type parameters is in scope (`check_type_exists` in
`src/check/utils/check_type_exists.ts`). This is what allows a generic body
to self-reference (`var Box other` inside `struct Box<T>` is fine) while
rejecting `var Box b` at a call site where `T` is unbound.

### Trait bounds

For `struct Container<T: Control>`:

- **At declaration** (`check_struct_node`): each named bound must be a known
  trait. The conformance of the eventual type _argument_ isn't checked here —
  it can't be, the arg isn't known yet.
- **At monomorphization** (`monomorphize` in
  `src/check/check_function_call_node.ts`): each concrete type arg is looked
  up among known structs and required to include every bound in its `traits`
  list. Primitives and non-conforming structs are rejected at the call site.

Functions and methods share both checks (`src/check/utils/type_bounds.ts`), and
their bodies are also checked once against the bounds alone
(`check_bounded_body`): a throwaway specialization binds each type parameter to
a stand-in struct that has its bounds' members and nothing else. Its errors are
reported in terms of `T`, and everything made for the stand-ins is dropped
afterwards. A struct's bounds don't restrict its methods' bodies this way.

### Generic free-function bodies are deferred

`check_function_node` registers a generic function (`is_generic = true`) but
does **not** check its body — the body is checked once per specialization,
after `T` is bound to a concrete name. A generic function is therefore never
emitted on its own; only its specializations are.

## Monomorphization

`monomorphize` in `src/check/check_function_call_node.ts` is the central
instantiation routine. It runs whenever a generic struct meets concrete type
arguments — a constructor call (`List<int>()`), a typed declaration
(`var List<int> x`), a field whose type is a generic instantiation, a method
call on a generic receiver, `spawn` (which instantiates `Task<T>`), or the
array method dispatcher.

The steps, for `List<int>`:

1. **Arity check.** Wrong number of type args is a hard error.
2. **Defer if any arg is still a type parameter.** If we're checking a field
   like `Buffer<T> items` _inside_ `struct List<T>`, `T` is unresolved, so no
   phantom `Buffer_T` is created. The enclosing generic will be monomorphized
   later, and at that point the substitution rewrites the field type to
   `Buffer_int`, which triggers its own monomorphization.
3. **Mangle a name and memoize.** `List<int>` → `List_int`;
   `Map<string, int>` → `Map_string_int`; `Buffer<List<int>>` →
   `Buffer_List_int` (the inner arg is already mangled by the time it arrives).
   If a struct with that name already exists, return it.
4. **Enforce trait bounds** against the concrete type args (see above).
5. **Build a substitution map** `{ T → "int", ... }`.
6. **Clone fields and methods**, applying `substitute_type` to every `Type`
   field and `substitute_body_types` to walk every statement and rewrite
   types throughout the bodies. Local labels are renamed to the mono name to
   avoid collisions. Field default values get the same substitution via
   `substitute_raw_in_node` (which also rewrites identifiers inside `#arch`
   raw blocks — see below).
7. **Resolve `Buffer<Elem>` fields.** A field of type `Buffer<T>` is
   re-routed to `Buffer<Elem>` or `HandleBuffer<Elem>` depending on whether
   the resolved element is a class/trait or a plain value, then
   monomorphized in turn. The clone's `self.`-rooted field accesses are
   re-typed from the mono struct's field declarations
   (`retype_self_field_chains`), so a body access typed `Buffer<T>` names
   the re-routed mono (`HandleBuffer_Elem`) instead of the substituted
   `Buffer<Elem>` spelling no build ever emits.
8. **Re-check custom `#init`.** Variadic-tuple constructors (e.g.
   `Map<K,V>(["a",1], ["b",2])`) get a fresh `#init` clone, re-checked in a
   scratch status so tuple types materialize and method calls bind against
   the new mono struct. When type args are omitted, they are inferred from
   the variadic tuple's element types.
9. **Inject into the root.** The mono struct is appended to
   `root.statements`, where the build phase will find it and emit it like
   any hand-written struct. The original generic struct is left in place
   with `is_generic = true` and skipped by the builders.

`substitute_type` recurses into `type_args`, `tuple_types`, and function
parameter/return types, so nested generics and generic function-pointers
substitute correctly.

### Nullable and array type arguments

Substitution is by NAME, so a `?` or `[]` on a type argument would be
dropped, and a nullable scalar or struct is not even one value in the
backends (it travels with a `_has` flag). So a nullable or array argument
instantiates the generic on a generated wrapper struct instead
(`src/check/utils/generic_arg_wrap.ts`): `int?` → `_Wrap_int_opt { var int?
value }`, `int[]` → `_Wrap_Arr_int { var Array<int> value }` (an owning
element makes the wrapper `mv`). Every generic body, Nomen or raw, sees an
ordinary struct. `Array<T>` itself is never wrapped.

The user never sees the wrapper. The checker:

- binds the wrapper in `monomorphize`, `monomorphize_enum` and free-function
  inference (`wrap_type_arg`), and in `mono_type_name`
  (`List<int?>` → `List__Wrap_int_opt`);
- wraps each argument bound to a wrapper-typed parameter or enum payload
  (`push(null)` → `push(_Wrap_int_opt(null))`);
- unwraps each result: a method result or field read becomes `<x>.value`
  (a call is hoisted to a `_unwrap_N` temp first: the backends read a
  nullable's value and flag as two loads), a `T?` result becomes
  `<x>?.value`, a free function's result is rewritten the same way, a
  `for x of` over a `List` binds the element type, and a match binding
  (`case .some(v)`) is renamed to a hidden `_wrapped_N` with
  `const v = _wrapped_N.value` prepended to the arm.

The unwrapped `.value` read is stamped `generic_unwrap`, which exempts it
from the copy-out-of-a-field rules: it is a borrow, exactly like
`List<string>.at(0)`. A declaration bound to it registers its borrow
against the hoisted call (`ValueNode.unwrap_source`), so `const a =
l.at_or_panic(0)` on a `List<int[]>` roots at `l` exactly as a plain
`List<W>` element does: a mutation of `l` invalidates `a`.

A wrapper over a non-array inner type that conforms to both `Hashable` and
`Equatable` (`int`, `string`, a deriving struct) conforms too, so a
`Set<int?>` or a `Map<string?, V>` key works. It derives both traits by the
same reflection defaults as a user struct, binding them as it is created
(`bind_and_check_trait_defaults`). Those defaults treat a nullable field's
`null` as its own value (`field.is_nullable`), and `==` on two nullable
scalars compares the flags as well as the values. An array wrapper conforms
to nothing, so `Set<int[]>` is a bound error (reported as `Array<int>`).

## Generic free functions

Generic functions take a separate path (`specialize_function` in
`src/check/check_function_call_node.ts`) because their type arguments are
**inferred from the call**, not written explicitly — Nomen has no
`unwrap<int>(box)` syntax.

Inference keys off generic-struct-typed parameters. For
`func unwrap<T> = (Box<T> box, out T)` called as `unwrap(b)` where
`b: Box<int>`:

1. Walk the generic function's params; for each one whose type is a generic
   struct (`Box<T>`), look at the corresponding call argument.
2. The argument's type carries the type args directly (`b` has
   `type_args = [int]`) if it was constructed with explicit args, or
   indirectly via `source_type_args` if it was itself the result of a prior
   monomorphization.
3. Build the substitution map `{ T → "int", Box → "Box_int" }`, eagerly
   monomorphize every generic-struct param type, then clone the function
   under the mangled name `unwrap_Box_int`, substitute types throughout the
   signature and body, and re-check it as an ordinary function.

The specialized function is memoized by name, so calling `unwrap` on two
`Box<int>` values reuses one specialization, while `Box<string>` produces a
second (`unwrap_Box_string`).

## `type` parameters

A free function can take a **type** as a parameter — `type T` (the ordinary
`Type name` order) or the plan's `T: type` spelling; both parse to the same
AST (docs/COMPTIME.md stage 4, R3/R4):

```nomen
func zero = (type T, out T) {
    var T x = T()
    return x
}

const int z = zero(int)   // argument is the bare type name
```

The parameter **names a type instead of holding a runtime value** — the
comptime-only category R4 calls for. Concretely:

- **Parse** (`src/parse/parse_function.ts`): the parameter is stamped
  `is_comptime_type`, its type annotation is the keyword `type`, and its
  NAME is registered in `func.type_params` — which routes the function
  through the entire existing generic-function machinery (deferred body,
  backend skip, specialization plumbing) with no new paths. Methods are
  rejected at parse (a method takes `<U>` instead), as are declaration keywords,
  constraints, and default values on a `type` parameter.
- **Specialization** (`specialize_function`): a comptime branch runs before
  the generic-struct inference. The argument must be a bare type name —
  grouped parens are unwrapped; a forwarded parameter name resolves through
  `status.comptime_type_bindings`. The name is validated against declared
  structs and builtins (enums/traits/bitsets/generic spellings are rejected
  with targeted messages), bound into the substitution map under the
  parameter NAME (`T` -> `Point`), and the argument is **spliced out of the
  call** while the parameter is **filtered out of the clone's signature** —
  R4 erasure: no runtime slot, so arity checks, per-argument checking,
  constraint collection, and both backends see only ordinary parameters.
- **Body composition**: everything downstream is the existing substitution
  machinery keyed by the parameter name — `substitute_body_types` rewrites
  `var T x` / `out T`, `substitute_generic_constructs` turns `T()` into the
  constructor call or the builtin's zero literal (a struct whose
  constructor REQUIRES arguments — fields without defaults — gets a
  zero-constructed call synthesized: each required parameter becomes its
  zero literal, `null`, or a nested constructor call, recursively),
  `substitute_pragma_iterables`
  - `rewrite_meta_name_chains` bind `META.info(T)` and the `#for` iterables,
    and the comptime predicates (`META.is_struct(T)`) fold so dead arms are
    dropped before the re-check.
- **Forwarding**: the re-check status carries `comptime_type_bindings`
  (parameter name -> bound name, threaded through `clone_status`), so a call
  inside the clone can pass the parameter on to another generic's `type`
  parameter (`inner(T)` inside `outer<T>` specialized over `int`). A
  monomorphized STRUCT body forwards its own type parameter the same way:
  `inner(T)` inside a `Wrapper<T>` method defers at the declaration check
  (the parameter is unbound there), and the mono clone chain resolves it —
  the comptime argument rewrites through the substitution map and the
  specialization runs on the spot (`resolve_deferred_type_param_calls`).
  The re-checked custom `#init` and synthesized `copy` bodies receive the
  same bindings, so they forward too.

## Generic traits

A generic trait `trait Viewable<T>` carries `type_params` like a struct; its
method/field signatures may reference `T` while the trait is being checked.
A conforming struct supplies concrete args:

```nomen
trait Greetable<T> {
    func code = (self, out int)
}

class Users: Greetable<User> { ... }
```

- **Arity validation** (`check_struct_node`): the args in `trait_args[i]`
  must match the count of the trait's `type_params`.
- **Conformance signature matching** (`check_trait_conformance`): the trait
  method's signature is first substituted with the conformance args, then
  compared structurally against the struct's override.
- **Vtable layout is unaffected.** Dispatch is keyed by trait name, so type
  args never enter the vtable. A generic trait dispatches exactly like a
  non-generic one.
- **Default-method synthesis** (`synthesize_generic_trait_defaults`): a
  generic trait's default body references `T`, which is unresolved at the
  trait level, so it can't be shared. Instead, each conforming struct gets
  its own synthesized override: the trait default is cloned, `T` is
  substituted with the conformance arg, `self` is retyped to the struct, and
  the body is rewritten. (Non-generic traits keep the shared default-body
  emission.)

## Raw code blocks

A generic struct's raw code blocks select their target through `#if`
(stage 5: the `#raw { ... }` block is wrapped like any statement, e.g. an
aarch64-asm arm under `#if META.arch == "aarch64"`), and are textually
substituted at monomorphization (`substitute_raw_in_node`). Type-parameter
identifiers are rewritten to valid C / asm spellings:

- `T` → the concrete C type (e.g. `long` for `int`)
- `T_SIZE` → the byte size (`8`)
- `T_destroy` → the type's `#destroy` symbol (e.g. `Animal_destroy`)
- `T_NEEDS_STRDUP` → `0` or `1`

This is the mechanism `Buffer<T>` uses to emit correctly-typed inline accessors
per element type without a separate specialization pass (see `core/System/Buffer.nm`).

## Building

The build phase has no generics-specific code. Both backends (C in
`src/build_c/`, AArch64 in `src/build_aarch64/`) skip any node with
`is_generic === true` and emit only the monomorphized clones that the check
phase injected into `root.statements`.

| Backend | Generic struct skip        | Generic function skip        |
| ------- | -------------------------- | ---------------------------- |
| C       | `build_struct_node.ts:17`  | (filtered before dispatch)   |
| AArch64 | `build_struct_node.ts:159` | `build_function_node.ts:145` |

A few spots resolve mangled names at the use site so codegen finds the right
clone:

- **Declarations** (`build_declaration_node.ts`) mangle `var Box<Point> b` to
  `Box_Point` for struct lookup, sizing, and field layout.
- **Method calls** on a generic receiver (`build_access_node.ts`) compute
  `Box_int` from `target_type.type_args` and fall back to searching for any
  specialized struct that defines the method.
- **Companion file** (`utils/c_companion.ts`) lowers a generic struct name to
  `void *` when emitting C prototypes for the aarch64 backend, since the
  concrete clones are what actually get declared.
- **Buffer fast path** (`build_access_node.ts`) matches both the generic name
  (`Buffer`) and any monomorphized name (`Buffer_int`, `Buffer_uint32`, ...)
  so strided loads/stores inline correctly per element type.

## Known gaps

- **No `type` parameters on methods** (rejected at parse). A method can declare
  its own `<U>`.
- **No bounds on trait type params.** `trait Foo<T: Bar>` is not supported, and
  a function's bound can't be a generic trait (`T: Iterable<int>`).
  (A `type` parameter takes no constraint — gate on the bound type with the
  comptime META predicates instead.)
- **`type` arguments accept instantiations.** `zero(List<int>)` names the
  monomorphized struct directly — the argument materializes the mono if no
  other use site exists yet, and nested spellings flatten
  (`Wrapper<List<int>>` binds `Wrapper_List_int`). Bare generic names
  (`zero(List)`) stay rejected with pointing guidance; enums, traits and
  bitsets are rejected as `type` arguments.
- **No monomorphization-level layout specialization.** Every `T` slot is
  8 bytes regardless of the concrete type. This is a deliberate consequence
  of the storage model (see [MEMORY.md](MEMORY.md)), not a bug, but it means
  a `List<char>` occupies the same memory as a `List<int>`.

## Implementation files

| File                                          | Purpose                                                                                                            |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `src/parse/parse_struct.ts`                   | Struct `<T: Bound>` and conformance `: Trait<Args>` parsing                                                        |
| `src/parse/parse_trait.ts`                    | Trait `<T>` parsing                                                                                                |
| `src/parse/parse_function.ts`                 | Function `<T>` parsing; `type T` / `T: type` comptime type parameters                                              |
| `src/parse/parse_type.ts`                     | Type-argument syntax at use sites; `Array<T>` rewrite                                                              |
| `src/parse/parse_expression.ts`               | Speculative generic-args parsing in expression context (`try_parse_generic_args`)                                  |
| `src/parse/utils/expect_close_angle.ts`       | Peels `>` off `>>` / `>>>` tokens at generic-close positions                                                       |
| `src/check/CheckStatus.ts`                    | `type_params` scope stack                                                                                          |
| `src/check/check_struct_node.ts`              | Struct type-param scoping, trait-bound declaration checks, conformance arity validation                            |
| `src/check/check_trait_node.ts`               | Trait type-param scoping                                                                                           |
| `src/check/check_function_node.ts`            | Registers generic functions; defers their body check                                                               |
| `src/check/utils/check_type_exists.ts`        | Rejects bare generic references outside their defining scope                                                       |
| `src/check/check_function_call_node.ts`       | `monomorphize`, `specialize_function`, `substitute_type`, `substitute_body_types`, generic-trait default synthesis |
| `src/check/check_access_node.ts`              | Field/method access on generic receivers; array method dispatch                                                    |
| `src/check/check_spawn_node.ts`               | `spawn` infers `T` and instantiates `Task<T>`                                                                      |
| `src/build_c/build_struct_node.ts`            | C backend: skips generic structs                                                                                   |
| `src/build_aarch64/build_struct_node.ts`      | AArch64 backend: skips generic structs and generic-trait default bodies                                            |
| `src/build_aarch64/build_function_node.ts`    | AArch64 backend: skips generic functions                                                                           |
| `src/build_aarch64/build_declaration_node.ts` | Resolves generic-typed declarations to mangled mono names                                                          |
| `src/build_aarch64/build_access_node.ts`      | Method-call name resolution on generic receivers; Buffer inline-access fast path                                   |
| `src/build_aarch64/utils/c_companion.ts`      | Lowers generic struct names to `void *` in the C companion file                                                    |
| `test/generics.test.ts`                       | Generic structs and free functions (parsing, checking, build, errors)                                              |
| `test/comptime_3.test.ts`                     | `type` parameters (both spellings, erasure, reflection composition, forwarding, errors)                            |
| `test/trait_1.test.ts`                        | Trait bounds on struct type params                                                                                 |
| `test/trait_3.test.ts`                        | Generic trait conformance, default-method synthesis, nested type args (the `>>` case)                              |
