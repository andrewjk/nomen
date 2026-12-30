"""Number every `_word_123` of the C on stdin by its first use, so that two compilers' output can be compared."""
import re, sys

seen, count = {}, {}

def number(m):
    name = m[0]
    if name not in seen:
        count[m[1]] = count.get(m[1], 0) + 1
        seen[name] = f"{m[1]}{count[m[1]]}"
    return seen[name]

names = re.compile(r"\b((?:_?[A-Za-z][A-Za-z]*_)+|_)(\d+)\b")
for line in sys.stdin:
    sys.stdout.write(names.sub(number, line))
