# Csv

## `struct Csv`

Comma-separated values (RFC 4180): the plain-text form of a spreadsheet.

```
const rows = Csv.parse("name,note\nann,\"tea, cake\"\n") !! List<List<string>>()
for row of rows {
    Console.write_line(row.at_or(1, ""))        // note, then tea, cake
}
const text = Csv.to_text(rows)
const tabbed = Csv.parse("a\tb", separator = '\t')
```

Every field is text, and the first row is a row like the others, even when it holds the
column names.

**Members:**

- `func parse = (string text, char separator = ',', out List<List<string>> !CsvError)` — Read `text` into its rows. Lines end with a line feed, with or without a carriage return before it, or with a carriage return alone. A field in quotes can hold separators and line breaks, and `""` for a quote. Spaces are kept, empty lines are skipped, and rows needn't be the same length.
- `func to_text = (List<List<string>> rows, char separator = ',', mv out string)` — `rows` as text that `parse` reads back, with a line feed after each one.
- `func to_line = (List<string> row, char separator = ',', mv out string)` — One row as text, with no line end, for writing a file row by row. A field is put in quotes when it has to be.
