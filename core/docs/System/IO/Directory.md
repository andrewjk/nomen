# Directory

## `struct Directory`

Helpers for working with filesystem directories. The ones that can fail return a
`Result` with a `DirectoryError`

**Members:**

- `create(string path) -> Result<bool, DirectoryError>`
- `create_all(string path) -> Result<bool, DirectoryError>`
- `remove(string path) -> Result<bool, DirectoryError>`
- `remove_all(string path) -> Result<bool, DirectoryError>`
- `exists(string path) -> bool`
- `list(string path) -> Result<List<string>, DirectoryError>`
- `walk(string path) -> Result<List<string>, DirectoryError>`
