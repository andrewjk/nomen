// Word frequencies: the same steps as the Nomen, Rust and Zig versions. Each
// pass lower-cases the text, splits it into words and counts each one in a map.
package main

import (
	"cmp"
	"fmt"
	"maps"
	"os"
	"slices"
	"strconv"
	"strings"
)

func next(seed *int, below int) int {
	*seed = (*seed*1103515245 + 12345) % 2147483648
	return (*seed / 65536) % below
}

// The word for a number: two letters for each digit in base 20.
func appendWord(sb *strings.Builder, number int, capital bool) {
	const first = "bcdfghjklmnprstvwzbd"
	const second = "aeiouaeiouaeiouaeiou"
	n := number
	upper := capital
	for {
		d := n % 20
		c := first[d]
		if upper {
			c -= 32
		}
		sb.WriteByte(c)
		upper = false
		sb.WriteByte(second[d])
		n /= 20
		if n == 0 {
			return
		}
	}
}

func makeText(words int) string {
	var sb strings.Builder
	seed := 42
	for i := 0; i < words; i++ {
		number := next(&seed, 8000) * next(&seed, 8000) / 8000
		appendWord(&sb, number, i%12 == 0)
		switch {
		case i%12 == 11:
			sb.WriteString(".\n")
		case i%5 == 4:
			sb.WriteString(", ")
		default:
			sb.WriteString(" ")
		}
	}
	return sb.String()
}

// How often each word of a lower-case text occurs.
func countWords(text string) map[string]int {
	counts := map[string]int{}
	for word := range strings.FieldsFuncSeq(text, func(c rune) bool { return c < 'a' || c > 'z' }) {
		counts[word]++
	}
	return counts
}

// The most frequent words, by count and then alphabetically.
func printTop(counts map[string]int, top int) {
	words := slices.SortedFunc(maps.Keys(counts), func(a, b string) int {
		if counts[a] != counts[b] {
			return cmp.Compare(counts[b], counts[a])
		}
		return strings.Compare(a, b)
	})
	for _, word := range words[:min(top, len(words))] {
		fmt.Println(word, counts[word])
	}
}

func main() {
	words, _ := strconv.Atoi(os.Args[1])
	passes, _ := strconv.Atoi(os.Args[2])
	text := makeText(words)
	distinct := 0
	for pass := 1; pass < passes; pass++ {
		distinct += len(countWords(strings.ToLower(text)))
	}
	counts := countWords(strings.ToLower(text))
	printTop(counts, 10)
	fmt.Printf("%d bytes, %d words\n", len(text), distinct+len(counts))
}
