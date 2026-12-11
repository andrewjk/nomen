# Hard-coded library names in the compiler

An audit of places where `src/` decides behaviour from a library method or
type **name** (`"to_array"`, `"at"`, `"List"`, …) rather than from something
the declaration says (its signature, its contracts, a trait, an attribute).

Method: every `pub`/`internal func` name in `core/System` was matched against
string literals in `src/` (comments excluded), then each hit was read in
context. About 150 library method names appear as literals; most of the
noise (`"add"`/`"cmp"`/`"mul"` as aarch64 mnemonics, `"value"`/`"left"` as
field names, `"match"`/`"spawn"` as node types) is left out below.

Each finding is graded:

- **Fine** — the name _is_ the contract: a trait method, an operator
  overload, or a documented intrinsic.
- **Brittle** — works today, but a new library method with the same meaning
  and a different name (`to_int_array`, `last`, `clear`) is silently treated
  differently, or a user method with the same name is mis-treated.
- **Unsound** — the name list is a safety argument and a missing name
  produces wrong code or a wrong "verified" verdict.

## 1. Ownership of a call's result decided by method name — Brittle/Unsound (fixed: `ref out`)

> **Done.** The return slot now carries ownership (SPEC, "Returned
> Ownership"): `ref out T` is a borrow, and plain `out T` is always owned (the
> return site copies a borrowed path). The checker stamps `borrow_return` on
> each call from the resolved function's signature, and every list below was
> replaced by `call_returns_borrow` in `build_common/string_return_analysis.ts`.
> A `ref out` body is checked to return only what it can lend. The library
> accessors (`at`, `at_or`, `first`, `get`, `get_or`, `load`, …) are declared
> `ref out`. What's left is codegen lowering, not ownership: the
> `slot_ptr`/`get_ptr` rewrite in `check_declaration_node.ts` and the JS
> intrinsics. (`scan_borrow_returns.ts`, which inferred class-typed borrows
> from bodies, is gone: `class` is retired and calls follow `ref out`.) The
> table below is the state before the fix.

The biggest cluster. Whether a call's result is a _borrow of the receiver's
storage_ or a _fresh owned value_ drives destroys, frees and copy insertion,
and it is decided from a list of names:

| Where                                                                           | Names                                                                                                       |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `build_common/string_return_analysis.ts:38` `is_container_borrow_accessor_name` | `at`, `at_or`, `at_or_panic`, `at_or_null`, `first`, `slice`, `get_or`, `get_or_panic`, `load`, `load_tail` |
| `build_common/string_return_analysis.ts:111` `is_call_site_borrow_accessor`     | `at`, `first`, `load` (a _different_, shorter list)                                                         |
| `build_common/string_return_analysis.ts:62` `is_library_container_get`          | `get`, admitted by receiver type `Map`/`List`/`Buffer`/`StableList`/`HandleBuffer`/`Arena`                  |
| `build_common/destroy_analysis.ts:379` `is_pure_borrow_element_load`            | the first list again, minus `load_tail` (a third copy)                                                      |
| `build_common/element_copy.ts:96` `is_array_element_read_value`                 | `at`, `at_or_panic`, `first`, `last` (a fourth list; `last` isn't in the others)                            |
| `check/check_declaration_node.ts:1780,1813`                                     | `at_or_panic`/`at_or`/`at_or_null` → `slot_ptr`; `at`/`get_or_panic` → `slot_ptr`/`get_ptr`                 |
| `build_common/scan_force_heap_strings.ts:171`                                   | `to_string` always yields a heap string                                                                     |

Problems:

- **Four diverging copies** of "which names borrow". `last` is a borrow in
  one, absent from the rest; `load_tail` is in one; `at_or_null` is missing
  from the call-site list. Adding a borrow accessor means finding all of them.
- **User methods with these names are misclassified.** The comment on
  `is_library_container_get` already says why `get` couldn't join the list:
  "user code freely defines owning `get` methods". The same is true of `at`
  and `first`: a user `func at = (self, int i, out string)` that builds a
  fresh string is classified as a borrow, so the caller never frees it.
- **A new library accessor is misclassified the other way** (`peek`,
  `last`, `get_ref`, …): treated as owned, so the caller frees memory the
  container still owns.

What would replace it: the signature already distinguishes some of this.
`mv out T` is owned (`owned_return`), and `out view T` (`List.slice`) is a
borrow. The gap is a plain `out T` from a container accessor, which today
means "borrow" for library containers and "owned" for user code. A return
mode that says _borrow_ (e.g. `out ref T` / `out view T` for element
accessors, or an `@borrows` attribute) would let every list above become one
check on `resolved_function.return_type`.

## 2. Fresh-array results decided by name — Brittle (the `to_array` case) (fixed: return type)

> **Done** for ownership: `returns_owned_array` (`build_common/element_copy.ts`)
> treats any call whose resolved return type is an array, other than a
> `ref out` borrow or a view, as handing its caller a fresh array, elements
> included. A user function or method returning `Array<Rec>` leaked every
> element's strings before; a `ref out` array binding was also freed by the
> caller (a double free with its owner) and now borrows. `is_array_with_call`
> folded into the same rule. The copyability error follows the signature
> too: a library call whose plain `out` result is a fresh array of the
> receiver's elements (`copy`, and `+` / `*` via `add` / `mul`, which went
> unchecked before), a static one that fills a fresh array from an argument
> of its element type (`Array.with`), or a List method returning a fresh
> array or list of its own type (`copy`, `to_array`). `StableList.copy` is
> still unchecked (FOLLOWUP.md). The table below is the state before the fix.

| Where                                                  | What                                                                                 |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| `build_common/element_copy.ts:42` `is_array_copy_call` | `to_array` on a `List` receiver; `copy` / `add` / `mul` with arity 0/1/1 on an array |
| `build_common/element_copy.ts:69` `is_array_with_call` | `with` with 2 params                                                                 |
| `check/check_access_node.ts:1357`                      | the element-copyability error for `copy` and `to_array` only                         |
| `check/check_function_call.ts:363,377`                 | the same error for `Array.copy` and `Array.with`                                     |

`is_array_copy_call` already half-does the right thing — it checks
`resolved_function.return_type.is_array` — but only after the name gate. A
`List.to_int_array()` or `Array.reversed()` returning a fresh `Array<T>`
wouldn't get its elements destroyed like `to_array`'s.

Replacement: "a call (not a borrow accessor, see §1) whose resolved return
type is a heap array owns its elements" is a type rule; the name gate can go.
The copyability error ("would share the elements' heap memory") likewise
belongs to _any_ library function that byte-copies elements, which could be
marked on the declaration rather than listed.

## 3. Array-length inference re-derived by name — Brittle (fixed: contracts)

> **Done** for methods: `collect_return_length` evaluates the contract's right
> side as arithmetic over literal lengths (`self.length + other.length`,
> `xs.length * 2`), reading each operand's length through its hoisted temp
> (`check/utils/literal_length.ts`). The `copy` and `add` special cases in
> `check_access_node.ts` are gone; any method with such a contract gets the
> inference, and so does a free function (`check_function_call.ts` stamps
> its result type).

`check/check_access_node.ts:1686` (`copy` keeps the receiver's literal
length) and `:1694` (`add` sums two literal lengths) hand-code facts the
library **already declares as contracts**:

```
pub func copy = (self, out Array<T>: out.length == self.length)
pub func add  = (self, Array<T> other, out Array<T>: out.length == self.length + other.length)
pub func with = (T value, int count: count >= 0, out Array<T>: out.length == count)
pub func to_array = (self, out Array<T>: out.length == self.length)   // List
```

Evaluating the `out.length == …` postcondition generically would cover all
four (and any future one) and delete the special cases.

## 4. Length tracking: mutators listed by name — Unsound (fixed: declared effects)

> **Fixed:** an unlisted `ref self` mutator on a List, StableList or count
> container now drops every guard-derived length fact on the receiver, and
> globals' facts erode too. The `truncate` shape below now reports
> "Parameter constraint cannot be verified".
>
> **Replaced by declared effects:** the name lists are gone. Each mutator
> declares its effect in its `out` contract (`out: self.length += 1`,
> `out T: self.length -= 1`, `out: self.length = n`), callers apply it
> (`apply_length_effects`), and any undeclared `ref self` / `ref` call
> drops the length facts on that receiver, user containers included.
> Each body is checked against its declaration (check_length_effects). The
> text below describes the behaviour before both fixes.
>
> **The length-property name list is gone too:** a no-argument method
> counts as a field path only when its `out` contract says which field it
> returns (`length = (self, out int: out == self.count)`), so
> `ll.length()` reads as `ll.count` and `for i of 0..ll.length()` proves
> `ll.at(i)`. Every `return` in such a method must return that field.
> `LinkedList`/`Tree.length`, `Graph.node_length`/`edge_length` and
> `StringBuilder.length` declare it.

`check/utils/flow_bounds.ts:1746–1850` (`apply_list_length_effect`) keeps an
exact length for `List`/`StableList`/`LinkedList`/`Tree` locals and proven
lower bounds on `x.length`:

- grows: `push`, and `add` on `LinkedList`/`Tree`
- shrinks: `pop`, `remove_at_or_panic` (bounds narrowed by one)
- no change: `set`, `set_or_panic`, `reserve`, `set_next`/`set_previous`/`set_left`/`set_right`
- anything else on `ref self`: exact length forgotten

The "anything else" branch only forgets `known_length`; **lower bounds
proven by an earlier guard survive**. So a shrinking method that isn't in the
list keeps a stale `length > 2` fact. `StableList.truncate` is one today.
Checked with `parse_with_imports` on the current tree:

```
var xs = StableList<int>()
xs.push(1)
xs.push(2)
xs.push(3)
if xs.length > 2 {
	xs.truncate(0)
	Console.write(xs.at(2).to_string())   // checks clean: no error
}
```

The same program with `List` and `xs.pop()` in place of `truncate(0)`
correctly reports a parameter-constraint error on `xs.at(2)`.

Related name lists in the same file: `["length", "size", "count", "cap"]`
treated as length properties (`:13`, `:138`, `:413`, `:1139`, `:1368`), and
`is_count_container_name` (`:1662`) naming `LinkedList` and `Tree`.

Replacement: the safe default for an unlisted `ref self` mutator is to drop
_all_ length facts on the receiver, not just the exact length. Longer term,
a postcondition on the mutator (`push`: `self.length == old.length + 1`) or
an attribute (`@grows(1)`, `@shrinks`) would let user containers join.

## 5. Library type names in checker/backends — Brittle (fixed: traits, signatures)

> **Done**: the List/StableList facts now follow declared traits, the C#
> way (FOLLOWUP.md, "Endgame: compiler magic keyed on marker traits"), not
> the type's name or its members:
>
> - **`Enumerable<T>`** (`check/utils/enumerable.ts`): `for x of` iterates
>   the elements of any conformer, counting up to the field its
>   `at(self, int i, ref out T)` contract bounds `i` by (`self.count`, or a
>   path like `self.items.length`). A fresh no-argument construction pins
>   that field at its literal default, and a free function given one
>   forgets its exact count. `List`, `StableList`, `LinkedList`, `Tree` and
>   `Graph` conform; a conformer whose `at` has no such bound is an error
>   where it declares the trait. A struct with the members but no
>   conformance gets none of it.
> - **`Indexable<T>`** (`check/utils/indexable.ts`): an element borrow is
>   tracked by its slot (`borrow.ts` `element_borrow_place_via`), and `set`
>   (with its checked twin `set_or_panic`) replaces only slot `i`.
>   `List` and `StableList` conform.
> - **`StableIndexable`** (memberless marker): a method whose `out` contract
>   grows the count (`out: self.length += 1`) keeps element borrows alive.
>   `StableList` conforms.
> - The `contains` equality check follows the `T_HAS_EQ` guard
>   (`check/utils/eq_guard.ts`): any generic method whose body guards a
>   search with `<P>_HAS_EQ` needs `==` on that type argument.
> - `List.copy()`'s element copyability check covers any one-element
>   container (`StableList`, `Set`), keyed on the copying signature.
>
> **Left**: `set_or_panic` is matched by name on an `Indexable` conformer
> (the trait only requires `set`), and `length` is still the field the
> in-place push bumps in both backends.
>
> Nested-array dispatch to the row-keyed mono follows `Array`'s
> signatures: a method whose declared return type is its element `T`
> (`T`, `T?`, `view T`) returns a ROW on a nested receiver, so it takes the
> row mono (`returns_row_element` in check_access_node).
>
> The in-place `push` lowering follows **`Appendable<T>`**
> (core/System/Appendable.nm): the receiver conforms, and `push` declares
> `out: self.length += 1`. The trait carries the primitives the lowering
> calls (`reserve`, `append_slot_ptr`); they hand out a raw slot address,
> so the trait is `internal` to System (a conformance clause now checks the
> trait's visibility). `length` is still the bumped field's name in both
> backends.
>
> `Channel.send` no longer copies a string by name: its `mv T` parameter
> means what it says, so an owned string variable is sent with `mv` (or
> `.copy()`), the same as `List.push`.

String literals for library types in `src/` (occurrences / files):
`List` 72/32, `Array` 62/29, `Buffer` 47/18, `Map` 34/19, `Box` 29/12,
`StableList` 22/10, `Set` 22/12, `Task` 21/11, `Thread` 20/11,
`HandleBuffer` 19/8, `Nursery` 15/10, `Fiber` 14/8, `Channel` 10/5.

Notable:

- ~~`check/check_for_loop_node.ts:48` — `for x of` over a struct only works
  for `List`/`StableList` (by name).~~ (done: `Enumerable<T>`)
- ~~`check/check_access_node.ts:1425` — `contains` requires `==` on the
  element only for `List`.~~ (done: the `T_HAS_EQ` guard)
- ~~`check/check_access_node.ts:1595` — `set`/`set_or_panic` on a List type
  invalidate element borrows; `check/check_access_node.ts:1851` — `push`
  keeps borrows only on `StableList`.~~ (done: `Indexable<T>`,
  `StableIndexable`)
- ~~`check/check_function_call.ts:1145` — `Channel.send` takes a string
  without `mv` because the library body copies it.~~ (done: `send` takes
  `mv`, like `List.push`)
- ~~`check/check_function_call.ts:2094` — the in-place `push` lowering is
  keyed on the name `push` plus the primitives it calls.~~ (done:
  `Appendable<T>`)
- ~~`check/check_access_node.ts:2264` `ROW_MONO_METHODS` — nested-array
  methods dispatched to the row mono, by name.~~ (done: the method's
  return type)

## 6. Fine: the name is the contract

- **Trait methods.** `to_string` for `Stringable`, `hash` for `Hashable`
  (`check/utils/enum_methods.ts:103–107` synthesizes them for enums that
  declare the trait), `copy` as the element-copy protocol
  (`build_common/element_copy.ts:28`, `destroy_analysis.ts:97`). These are
  how the language is meant to work. `copy` is now the `Copyable` trait's
  method: the compiler calls a struct's `copy` (`Array.copy()` per element,
  container loads, payload and field copies) only when it was synthesized
  or the struct declares `Copyable` (`copy_protocol_method` in
  build_common/copy_protocol.ts), and an `mv struct` that writes `copy`
  without declaring it is an error. `List`, `StableList`, `Set`, `Map`,
  `Buffer` and `HandleBuffer` declare it.
- **Operator overloads.** `cmp`/`add`/`mul` come from `#op_cmp`/`#op_add`/
  `#op_mul` (`parse/parse_function.ts:85–93`), so the name is generated by
  the compiler itself.
- **Enum/bitset `to_string`** delegating to `int.to_string`
  (`check/check_access_node.ts:1216`, `build_aarch64/build_access_node.ts:2388`).
- **Result `fail` case** (`check_operation_node.ts:83`, `check_return_node.ts`,
  `check_match_node.ts:413`) — part of the language's error model.
- **Documented intrinsics.** `Nursery.start`
  (`check_access_node.ts:857–875`, documented in ASYNC.md),
  `System::range_array` for runtime ranges (`check_range_node.ts:72`),
  `tick`/`id` in the generated UI handler pumps (`check/utils/handlers.ts`).
- **Built-in `length`** on arrays, views and strings in every backend — a
  language field, not a library method.
- **Regex pattern lint** (`check/check_function_call.ts:2811`) — the list
  matches every `pub func` in `Regex.nm` today and is gated to the library's
  own `Regex` struct. A new entry point would just go unlinted.
- **C name collisions** (`build_c/utils/c_function_name.ts`) — libc symbols
  (`open`, `read`, `write`, …) that need mangling. Correct by nature.
- **JS backend library map** (`build_js/library.ts`,
  `build_js/build_access_node.ts`) — by design: the JS backend doesn't emit
  the library's Nomen bodies, it maps each supported method to a JS
  equivalent. Unmapped methods fall back to a warning stub. Expected to be a
  name table; the risk is only that it drifts from the library.
- **Buffer primitives** (`owning_buffer_specialize.ts`, `neon_plan.ts`:
  `load`/`store`/`alloc`/`destroy_at`) — these are the raw primitives the
  backends specialize; naming them is the point.

## Suggested order

1. ~~§4 — make unlisted mutators drop lower bounds too~~ (done: declared
   effects; an undeclared `ref` call drops the facts on every field below
   the receiver, apart from `const` fields and direct `readonly` ones).
2. ~~§1 — merge the four borrow-accessor lists into one function, then decide
   on a signature-level borrow marker so user `at`/`first` are classified by
   what they return, not what they're called.~~ (done: `ref out T`)
3. ~~§2/§3 — drive fresh-array ownership and length inference from the return
   type and the `out.length == …` contracts.~~ (done)
4. ~~§5 — replace `List`/`StableList` name checks with declared traits.~~
   (done: `Enumerable<T>`, `Indexable<T>`, `StableIndexable` and the
   `T_HAS_EQ` guard; `Channel.send` takes `mv` like `List.push`; the
   in-place `push` follows `Appendable<T>`; nested-array row dispatch
   follows `Array`'s return types.)
5. ~~§4 — the `length`/`size`/`count`/`cap` method list.~~ (done:
   returned-field contracts, `out int: out == self.count`)
6. ~~§6 — `copy` as a convention.~~ (done: `Copyable`)
