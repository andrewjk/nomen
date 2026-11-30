/* The Computer Language Benchmarks Game
 * https://salsa.debian.org/benchmarksgame-team/benchmarksgame/
 *
 * contributed by Mark van Weert
 * based on Go#6 C++#2
 * made single-threaded (no goroutines) for this suite
 */

package main

import (
	"bufio"
	"fmt"
	"math"
	"os"
	"sort"
	"strings"
)

var toNum = strings.NewReplacer("A", string(0), "C", string(1), "T", string(2), "G", string(3))
var toChar = []byte{'A', 'C', 'T', 'G'}

func main() {
	dna := input()

	out := bufio.NewWriter(os.Stdout)
	defer out.Flush()
	fmt.Fprintln(out, WriteFrequencies(dna, 1))
	fmt.Fprintln(out, WriteFrequencies(dna, 2))
	fmt.Fprintln(out, WriteCount(dna, "GGT"))
	fmt.Fprintln(out, WriteCount(dna, "GGTA"))
	fmt.Fprintln(out, WriteCount(dna, "GGTATT"))
	fmt.Fprintln(out, WriteCount(dna, "GGTATTTTAATT"))
	fmt.Fprintln(out, WriteCount(dna, "GGTATTTTAATTTATAGT"))
}

// input returns the transformed data
func input() []byte {
	fileName := "25000_in"
	if len(os.Args) > 1 {
		fileName = os.Args[1]
	}
	if f, err := os.Open(fileName); err == nil {
		defer f.Close()
		scanner := bufio.NewScanner(f)
		data := readStdin(scanner)
		// A = 0, C = 1, T = 2, G = 3
		for idx := range data {
			data[idx] = data[idx] >> 1 & 3
		}
		return data
	} else {
		panic(err)
	}
}

// readStdin returns the data marked with >THREE from stdin
func readStdin(scanner *bufio.Scanner) []byte {
	var lineCount int
	for scanner.Scan() {
		// Keep reading until we encounter the start marker >THREE
		line := scanner.Text()
		if len(line) == 0 {
			continue
		}
		lineCount++
		if line[0] == '>' && strings.HasPrefix(string(line), ">THREE") {
			data := make([]byte, 0, lineCount*61)
			for scanner.Scan() {
				line := scanner.Text()
				if len(line) > 0 {
					data = append(data, line...)
				}
			}
			return data
		}
	}
	return []byte{}
}

// WriteFrequencies returns the frequencies of the nucleotides with the given length
func WriteFrequencies(data []byte, size int) string {
	// Get counts
	counts := startCount32(data, size)

	// Store the map keys and values in a struct to sort them
	type kv struct {
		Key   uint32
		Value int
	}
	var sortedCounts []kv
	for k, v := range counts {
		sortedCounts = append(sortedCounts, kv{k, *v})
	}

	sort.Slice(sortedCounts, func(i, j int) bool {
		if sortedCounts[i].Value != sortedCounts[j].Value {
			return sortedCounts[i].Value > sortedCounts[j].Value
		}
		return sortedCounts[i].Key < sortedCounts[j].Key
	})

	sum := float32(len(data) - size + 1)
	var result string
	for _, count := range sortedCounts {
		result += fmt.Sprintf("%v %.3f\n", decompress32(count.Key, size), 100.0*float32(count.Value)/sum)
	}

	return result
}

// WriteCount returns the number of given nucleotides in the data
func WriteCount(data []byte, nucleotide string) string {
	size := len(nucleotide)

	if len(nucleotide) <= 16 {
		// Get counts nucleotide key can fit in an uint32
		counts := startCount32(data, size)

		key := compress32([]byte(toNum.Replace(nucleotide)))

		count := counts[key]
		if count == nil {
			count = new(int)
		}

		return fmt.Sprintf("%v\t%v", *count, nucleotide)

	} else {
		// Get counts for longer nucleotides
		counts := startCount64(data, size)
		key := compress64([]byte(toNum.Replace(nucleotide)))
		count := counts[key]
		if count == nil {
			count = new(int)
		}

		return fmt.Sprintf("%v\t%v", *count, nucleotide)
	}
}

// startCount32 / startCount64: single-threaded. The Benchmarks Game original
// split the scan across runtime.NumCPU() goroutines (each striding by the
// goroutine count) and merged the maps; this suite measures one thread, so
// the same counting loop runs once over the whole sequence.
func startCount32(data []byte, size int) map[uint32]*int {
	m := make(map[uint32]*int)
	calc32(data, m, size)
	return m
}

func startCount64(data []byte, size int) map[uint64]*int {
	m := make(map[uint64]*int)
	calc64(data, m, size)
	return m
}

// calc32 / calc64 count every size-length window with a rolling key.
func calc32(data []byte, result map[uint32]*int, size int) {
	if len(data) < size {
		return
	}
	mask := ^uint32(math.MaxUint32 << uint(2*size))
	var key uint32
	for i := 0; i < size-1; i++ {
		key = key<<2 | uint32(data[i])
	}
	for idx := size - 1; idx < len(data); idx++ {
		key = (key<<2 | uint32(data[idx])) & mask
		// For a low number of different keys using a map with
		// pointers is faster than just using a value map and do: m[key]++
		p, ok := result[key]
		if !ok {
			p = new(int)
			result[key] = p
		}
		*p++
	}
}

func calc64(data []byte, result map[uint64]*int, size int) {
	if len(data) < size {
		return
	}
	mask := ^uint64(math.MaxUint64 << uint(2*size))
	var key uint64
	for i := 0; i < size-1; i++ {
		key = key<<2 | uint64(data[i])
	}
	for idx := size - 1; idx < len(data); idx++ {
		key = (key<<2 | uint64(data[idx])) & mask
		p, ok := result[key]
		if !ok {
			p = new(int)
			result[key] = p
		}
		*p++
	}
}

func compress64(sequence []byte) uint64 {
	var num uint64
	for _, char := range sequence {
		num = num<<2 | uint64(char)
	}
	return num
}

func compress32(sequence []byte) uint32 {
	var num uint32
	for _, char := range sequence {
		num = num<<2 | uint32(char)
	}
	return num
}

func decompress32(num uint32, length int) string {
	var sequence = make([]byte, length)
	for i := 0; i < length; i++ {
		sequence[length-i-1] = toChar[byte(num&3)]
		num = num >> 2
	}
	return string(sequence)
}
