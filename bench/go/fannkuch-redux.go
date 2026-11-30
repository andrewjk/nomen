/*
 * The Computer Language Benchmarks Game
 * https://salsa.debian.org/benchmarksgame-team/benchmarksgame/
 *
 * contributed by Oleg Mazurov, June 2010
 * flag.Arg hack by Isaac Gouy
 * Stack allocation by Jan Pfeifer (2020)
 *
 * Single-threaded: the same permutation walk as fannkuch-redux-mt.go, run
 * over the whole index range in one goroutine (no chunks, no atomics), like
 * the Nomen, Rust and Zig versions. fannkuch-redux-mt.go is the concurrent
 * variant.
 */

package main

import (
	"flag"
	"fmt"
	"log"
	"strconv"
)

// Constant maximum size for N, so the arrays live on the stack.
const MAX_N = 16

func fannkuch(n int) (int, int) {
	var fact [MAX_N + 1]int
	fact[0] = 1
	for i := 1; i <= n; i++ {
		fact[i] = fact[i-1] * i
	}

	var p, pp, count [MAX_N]int
	for i := 0; i < n; i++ {
		p[i] = i
	}

	maxFlips := 0
	checkSum := 0
	idxMax := fact[n]

	for idx, sign := 0, true; ; sign = !sign {
		// Count flips.
		first := p[0]
		if first != 0 {
			flips := 1
			if p[first] != 0 {
				copy(pp[:], p[:])
				p0 := first
				for {
					flips++
					for i, j := 1, p0-1; i < j; i, j = i+1, j-1 {
						pp[i], pp[j] = pp[j], pp[i]
					}
					t := pp[p0]
					pp[p0] = p0
					p0 = t
					if pp[p0] == 0 {
						break
					}
				}
			}
			if maxFlips < flips {
				maxFlips = flips
			}
			if sign {
				checkSum += flips
			} else {
				checkSum -= flips
			}
		}

		if idx++; idx == idxMax {
			break
		}

		// Next permutation.
		if sign {
			p[0], p[1] = p[1], first
		} else {
			p[1], p[2] = p[2], p[1]
			for k := 2; ; k++ {
				if count[k]++; count[k] <= k {
					break
				}
				count[k] = 0
				for j := 0; j <= k; j++ {
					p[j] = p[j+1]
				}
				p[k+1] = first
				first = p[0]
			}
		}
	}
	return checkSum, maxFlips
}

func main() {
	n := 12
	flag.Parse()
	if flag.NArg() == 1 {
		n, _ = strconv.Atoi(flag.Arg(0))
	}
	if n < 1 || n >= MAX_N {
		log.Fatalf("N must be in [1, %d)", MAX_N)
	}
	chk, res := fannkuch(n)
	fmt.Printf("%d\nPfannkuchen(%d) = %d\n", chk, n, res)
}
