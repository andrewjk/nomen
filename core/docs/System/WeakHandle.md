# WeakHandle

## `struct WeakHandle<T> : WeakReferable`

A weak reference to an object that may be destroyed elsewhere, such as by the OS. It
keeps nothing alive; `get` returns the object, or null once it is gone.

```
var w = WeakHandle<Window>(window)
var Window? live = w.get()
```

**Members:**

- `func #init = (ref self, T object)` — A handle to `object`, which something else has to own.
- `func get = (self, ref out T?)` — The object, or null when it has been destroyed. Bind the result to `T?` and check it.
