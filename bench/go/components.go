// Connected components of a sparse graph by label propagation, the same
// algorithm as the Nomen, Rust and Zig versions.

package main

import (
	"fmt"
	"os"
	"strconv"
)

type graph struct {
	offsets []int64
	targets []int64
}

func buildGraph(nodes, degree int64) graph {
	var g graph
	var seed int64 = 42
	const group = 4096
	for v := int64(0); v < nodes; v++ {
		g.offsets = append(g.offsets, int64(len(g.targets)))
		base := v - v%group
		for d := int64(0); d < degree; d++ {
			seed = (seed*1103515245 + 12345) % 2147483648
			t := base + (seed/65536)%group
			if t < nodes {
				g.targets = append(g.targets, t)
			}
		}
	}
	g.offsets = append(g.offsets, int64(len(g.targets)))
	return g
}

func propagate(g *graph, labels []int64) int64 {
	var changed int64
	for v := range labels {
		best := labels[v]
		for _, t := range g.targets[g.offsets[v]:g.offsets[v+1]] {
			if l := labels[t]; l < best {
				best = l
				labels[v] = best
				changed++
			}
		}
	}
	return changed
}

func main() {
	nodes, _ := strconv.ParseInt(os.Args[1], 10, 64)
	rounds, _ := strconv.ParseInt(os.Args[2], 10, 64)
	g := buildGraph(nodes, 16)
	var total int64
	for r := int64(0); r < rounds; r++ {
		var labels []int64
		for v := int64(0); v < nodes; v++ {
			labels = append(labels, v)
		}
		passes := int64(1)
		for propagate(&g, labels) > 0 {
			passes++
		}
		var count int64
		for v, l := range labels {
			if l == int64(v) {
				count++
			}
		}
		total += count*1000 + passes
	}
	fmt.Println(len(g.targets), total)
}
