# Hex

## `struct Hex`

Hex (base16) encoding of bytes — lowercase `encode`, case-insensitive `decode`

    Console.write(Hex.encode("\xDE\xAD"))   // "dead"
    match Hex.decode("DEad") {
    	case .ok(bytes) -> Console.write("\{bytes.length}")   // 2
    	case .fail(e) -> Console.write("bad hex")
    }

**Members:**

- `func encode = (view string data, mv out string)`
- `func decode = (view string text, out string ! HexError)`
