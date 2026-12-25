# Hashable

## `trait Hashable`

A trait for values that can be hashed to an unsigned integer. A struct that
conforms to `Hashable` and does not define its own `hash` method gets one
bound from the reflection default below (`#self` becomes the struct's name,
the `#for` walk unrolls over `META.info(#self).fields`, combining each field
into `acc * 31 + value`): scalar fields (int/bool/char) cast to `uint`, and
`Hashable` struct fields call their own `hash`, and a nullable field hashes
null apart from every value. A field with neither shape
(a `float`, say) is a per-field compile error in the generated body; a
hand-written method always wins.

The derivation is attribute-configured: a field marked `@hash_ignore` is
skipped by the walk, so identity-only fields (a cache slot, a stamp) don't
perturb the hash. A field's own `hash` may consult its attributes the same
way.

**Members:**

- `func hash = (self, out uint)` — A hash of the value. The default combines the hashes of every field not marked `@hash_ignore`.
