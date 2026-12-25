# Tooltip

## `func set_tooltip = (uint64 handle, string text)`

Tooltip helpers — attach hover text to any control by its handle

Not a control: a tooltip is one property of the view the handle names,
so this is a pair of free functions over `view.toolTip` (macOS). The
helper shape means ANY control gains tooltips without per-control API
surface — pass `button.handle`. iOS has no hover concept (TODO stubs;
see GUI_PLAN Tier 1 #18).

## `func get_tooltip = (uint64 handle, out string)`

The tooltip text attached to the view `handle`, or "" when it has none.
