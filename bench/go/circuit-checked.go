// Simulates a logic circuit, 64 test cases at a time: an n-bit multiplier made
// of NAND gates. The same circuit as the Nomen, Rust and Zig versions.

package main

import (
	"cmp"
	"fmt"
	"os"
	"slices"
	"strconv"
)

const maxWires = 10000

type gate struct {
	a, b, result uint32
}

type circuit struct {
	gates   []gate
	levels  []int
	outputs []uint32
}

func (c *circuit) wire(level int) uint32 {
	if len(c.levels) >= maxWires {
		panic("too many wires")
	}
	c.levels = append(c.levels, level)
	return uint32(len(c.levels) - 1)
}

func (c *circuit) nand(a, b uint32) uint32 {
	result := c.wire(max(c.levels[a], c.levels[b]) + 1)
	c.gates = append(c.gates, gate{a, b, result})
	return result
}

func (c *circuit) and(a, b uint32) uint32 {
	n := c.nand(a, b)
	return c.nand(n, n)
}

// add is a full adder: nine gates giving the sum and the carry.
func (c *circuit) add(a, b, carry uint32) (uint32, uint32) {
	ab := c.nand(a, b)
	half := c.nand(c.nand(a, ab), c.nand(b, ab))
	hc := c.nand(half, carry)
	sum := c.nand(c.nand(half, hc), c.nand(carry, hc))
	return sum, c.nand(ab, hc)
}

// byLevel puts the gates in order, so that each depends only on earlier levels.
func (c *circuit) byLevel() []gate {
	sorted := slices.Clone(c.gates)
	slices.SortStableFunc(sorted, func(x, y gate) int {
		return cmp.Compare(c.levels[x.result], c.levels[y.result])
	})
	return sorted
}

// Wires 0..n and n..2n are the inputs, and wire 2n is always 0.
func multiplier(n int) *circuit {
	c := &circuit{}
	var a, b []uint32
	for range n {
		a = append(a, c.wire(0))
	}
	for range n {
		b = append(b, c.wire(0))
	}
	zero := c.wire(0)
	// Add up the rows of a long multiplication, one bit of b at a time.
	c.outputs = slices.Repeat([]uint32{zero}, 2*n)
	for i := range n {
		carry := zero
		for j := range n {
			product := c.and(a[j], b[i])
			c.outputs[i+j], carry = c.add(c.outputs[i+j], product, carry)
		}
		c.outputs[i+n] = carry
	}
	return c
}

func run(gates []gate, wires []int64) {
	for _, g := range gates {
		wires[g.result] = ^(wires[g.a] & wires[g.b])
	}
}

func main() {
	n, _ := strconv.Atoi(os.Args[1])
	batches, _ := strconv.Atoi(os.Args[2])
	c := multiplier(n)
	gates := c.byLevel()
	wires := make([]int64, maxWires)
	var seed, checksum int64 = 42, 0
	for range batches {
		for i := range wires[:2*n] {
			seed = seed*6364136223846793005 + 1442695040888963407
			wires[i] = seed ^ (seed >> 32)
		}
		run(gates, wires)
		for _, w := range c.outputs {
			checksum = checksum*31 + wires[w]
		}
	}
	// Check the last batch against ordinary multiplication.
	wrong := 0
	for test := range 64 {
		var a, b, product int64
		for i := range n {
			a += ((wires[i] >> test) & 1) << i
			b += ((wires[i+n] >> test) & 1) << i
		}
		for i, w := range c.outputs {
			product += ((wires[w] >> test) & 1) << i
		}
		if a*b != product {
			wrong++
		}
	}
	fmt.Printf("%d gates, %d wrong, checksum %d\n", len(gates), wrong, checksum)
}
