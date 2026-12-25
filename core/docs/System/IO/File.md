# File

## `struct File`

A file handle for reading and writing (`open`/`close`/`read_line`/…), plus static
one-shot helpers. The ones that can fail return a `Result` with a `FileError`

**Members:**

- `open(string path, string mode) -> Result<bool, FileError>`
- `close() -> Result<bool, FileError>`
- `read_all() -> Result<string, FileError>`
- `write_all(string data) -> Result<bool, FileError>`
- `read_line() -> Result<string, FileError>`
- `write_line(string data) -> Result<bool, FileError>`
- `read_chunk(int size) -> Result<string, FileError>`
- `write_chunk(string data, int size) -> Result<bool, FileError>`

**Static members:**

- `read_all(string path) -> Result<string, FileError>`
- `write_all(string path, string data) -> Result<bool, FileError>`
- `append_all(string path, string data) -> Result<bool, FileError>`
- `copy(string from, string to) -> Result<bool, FileError>`
- `rename(string from, string to) -> Result<bool, FileError>`
- `delete(string path) -> Result<bool, FileError>`
- `exists(string path) -> bool`
- `info(string path) -> Result<FileInfo, FileError>`
- `link_info(string path) -> Result<FileInfo, FileError>`
- `set_mode(string path, int mode) -> Result<bool, FileError>`
