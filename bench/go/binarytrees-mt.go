/* The Computer Language Benchmarks Game
 * https://salsa.debian.org/benchmarksgame-team/benchmarksgame/
 *
 * contributed by The Go Authors.
 * based on C program by Kevin Carson
 * flag.Arg hack by Isaac Gouy
 * *reset*
 *
 * binarytrees-mt: the concurrent variant of binarytrees.go. Each depth's
 * batch runs in its own goroutine on every core (GOMAXPROCS default).
 */

package main

import (
	"fmt"
	"os"
	"strconv"
	"sync"
)

type Node struct {
	left  *Node
	right *Node
}

func bottomUpTree(depth int) *Node {
	if depth <= 0 {
		return &Node{}
	}
	return &Node{bottomUpTree(depth - 1), bottomUpTree(depth - 1)}
}

func (n *Node) itemCheck() int {
	if n.left == nil {
		return 1
	}
	return 1 + n.left.itemCheck() + n.right.itemCheck()
}

const minDepth = 4

func main() {
	maxDepth := 5
	if len(os.Args) > 1 {
		if _n, err := strconv.Atoi(os.Args[1]); err == nil {
			maxDepth = _n
		}
	}

	if minDepth+2 > maxDepth {
		maxDepth = minDepth + 2
	}
	stretchDepth := maxDepth + 1

	check := bottomUpTree(stretchDepth).itemCheck()
	fmt.Printf("stretch tree of depth %d\t check: %d\n", stretchDepth, check)

	longLivedTree := bottomUpTree(maxDepth)

	// Each depth's batch is an independent goroutine (each does about the
	// same work: 2^(max+min) nodes); results print in depth order.
	count := (maxDepth-minDepth)/2 + 1
	checks := make([]int, count)
	var wg sync.WaitGroup
	for k := 0; k < count; k++ {
		wg.Add(1)
		go func(k int) {
			defer wg.Done()
			depth := minDepth + 2*k
			iterations := 1 << uint(maxDepth-depth+minDepth)
			sum := 0
			for i := 1; i <= iterations; i++ {
				sum += bottomUpTree(depth).itemCheck()
			}
			checks[k] = sum
		}(k)
	}
	wg.Wait()
	for k := 0; k < count; k++ {
		depth := minDepth + 2*k
		iterations := 1 << uint(maxDepth-depth+minDepth)
		fmt.Printf("%d\t trees of depth %d\t check: %d\n", iterations, depth, checks[k])
	}
	fmt.Printf("long lived tree of depth %d\t check: %d\n", maxDepth, longLivedTree.itemCheck())
}
