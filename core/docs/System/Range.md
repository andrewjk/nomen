# Range

## `func range_array = (int lo, int hi, out Array<int>)`

A new array of the ints from `lo` up to (not including) `hi` — empty when
`hi <= lo`. A range with runtime bounds used as an array value
(`return lo .. hi`) builds its array with this.
