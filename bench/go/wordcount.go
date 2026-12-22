// Word frequencies: the same steps as the Nomen, Rust and Zig versions. Each
// pass lower-cases the text, splits it into words and counts each one in a map.
package main

import (
	"fmt"
	"math"
	"os"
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

type Counts struct {
	words  []string
	counts map[string]int
}

func (c *Counts) add(word string) {
	if _, ok := c.counts[word]; !ok {
		c.words = append(c.words, word)
	}
	c.counts[word]++
}

func countWords(text string) Counts {
	found := Counts{counts: map[string]int{}}
	lower := strings.ToLower(text)
	start := 0
	for i := 0; i < len(lower); i++ {
		c := lower[i]
		if c < 'a' || c > 'z' {
			if start < i {
				found.add(lower[start:i])
			}
			start = i + 1
		}
	}
	if start < len(lower) {
		found.add(lower[start:])
	}
	return found
}

// The most frequent words, by count and then alphabetically.
func printTop(found Counts, top int) {
	lastCount := math.MaxInt
	last := ""
	for n := 0; n < top; n++ {
		best := 0
		bestWord := ""
		for _, word := range found.words {
			count := found.counts[word]
			after := count < lastCount || count == lastCount && word > last
			if after && (count > best || count == best && word < bestWord) {
				best = count
				bestWord = word
			}
		}
		fmt.Println(bestWord, best)
		lastCount = best
		last = bestWord
	}
}

func main() {
	words, _ := strconv.Atoi(os.Args[1])
	passes, _ := strconv.Atoi(os.Args[2])
	text := makeText(words)
	distinct := 0
	for pass := 1; pass < passes; pass++ {
		distinct += len(countWords(text).words)
	}
	found := countWords(text)
	printTop(found, 10)
	fmt.Printf("%d bytes, %d words\n", len(text), distinct+len(found.words))
}
