# Random

## `mv struct Random`

A fast pseudo-random number generator (splitmix64). `Random()` seeds itself from the
clock, so generators created back to back still give independent streams; pass a seed
for a reproducible sequence. Not cryptographically secure: its output can be predicted
from a little of it, so never use it for keys, salts, nonces, tokens or passwords; use
`Crypto::SecureRandom` for those.

```
var rng = Random()
const roll = rng.below(6) + 1
const delay = rng.range(1000, 10000)
```

**Members:**

- `var uint64 state = 0` — The generator's 64-bit state.
- `func #init = (ref self)` — A generator seeded from the clock.
- `func #init = (ref self, uint64 seed)` — A generator seeded with `seed`: the same seed always gives the same sequence.
- `func next = (ref self {}, out uint64)` — The next pseudo-random 64-bit value.
- `func below = (ref self {}, uint64 bound, out uint64)` — A pseudo-random value in `[0, bound)`. A `bound` of 0 gives 0. Very large bounds have a slight bias.
- `func range = (ref self {}, uint64 lo, uint64 hi, out uint64)` — A pseudo-random value in `[lo, hi]`, both ends included. Gives `lo` when `hi <= lo`.
