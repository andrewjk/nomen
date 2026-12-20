// A particle system stored as parallel arrays, the same steps as the Nomen,
// Rust and Zig versions.

package main

import (
	"fmt"
	"os"
	"strconv"
)

type particles struct {
	x, y, vx, vy []float64
}

func build(count int) particles {
	var p particles
	var seed int64 = 42
	next := func() float64 {
		seed = (seed*1103515245 + 12345) % 2147483648
		return float64(seed) / 2147483648.0
	}
	for i := 0; i < count; i++ {
		p.x = append(p.x, next())
		p.y = append(p.y, next())
		p.vx = append(p.vx, next()-0.5)
		p.vy = append(p.vy, 0.0)
	}
	return p
}

func step(p *particles, dt float64) {
	for i := 0; i < len(p.x) && i < len(p.y) && i < len(p.vx) && i < len(p.vy); i++ {
		p.vx[i] = p.vx[i] * 0.999
		p.vy[i] = (p.vy[i] - float64(9.8*dt)) * 0.999
		p.x[i] = p.x[i] + float64(p.vx[i]*dt)
		p.y[i] = p.y[i] + float64(p.vy[i]*dt)
		if p.x[i] < 0.0 || p.x[i] > 1.0 {
			p.vx[i] = 0.0 - p.vx[i]
		}
		if p.y[i] < 0.0 {
			p.y[i] = 0.0
			p.vy[i] = p.vy[i] * -0.8
		}
	}
}

func main() {
	count, _ := strconv.Atoi(os.Args[1])
	steps, _ := strconv.Atoi(os.Args[2])
	p := build(count)
	for s := 0; s < steps; s++ {
		step(&p, 0.001)
	}
	sum := 0.0
	for _, y := range p.y {
		sum += y
	}
	fmt.Println(int64(sum * 1000.0))
}
