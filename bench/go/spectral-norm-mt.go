// spectral-norm-mt: the concurrent variant of spectral-norm.go. Every
// matrix-vector product runs its 128-row bands as goroutines on every core.

package main

import (
	"flag"
	"fmt"
	"math"
	"strconv"
	"sync"
)

var n = 0

type Vec []float64

func evala(i int, j int) int {
	return (i+j)*(i+j+1)/2 + i + 1
}

// Each product splits its output rows into bands of 128, one goroutine
// each, and joins before returning. The band loops are plain functions
// (not closures) so they compile like the sequential version's.
const band = 128

func timesRange(v, u Vec, lo, hi int, wg *sync.WaitGroup) {
	defer wg.Done()
	for i := lo; i < hi; i++ {
		a := 0.0
		for j := 0; j < len(u); j++ {
			a += u[j] / float64(evala(i, j))
		}
		v[i] = a
	}
}

func timesTransRange(v, u Vec, lo, hi int, wg *sync.WaitGroup) {
	defer wg.Done()
	for i := lo; i < hi; i++ {
		a := 0.0
		for j := 0; j < len(u); j++ {
			a += u[j] / float64(evala(j, i))
		}
		v[i] = a
	}
}

func times(v, u Vec) {
	var wg sync.WaitGroup
	for lo := 0; lo < len(v); lo += band {
		wg.Add(1)
		go timesRange(v, u, lo, min(lo+band, len(v)), &wg)
	}
	wg.Wait()
}

func times_trans(v, u Vec) {
	var wg sync.WaitGroup
	for lo := 0; lo < len(v); lo += band {
		wg.Add(1)
		go timesTransRange(v, u, lo, min(lo+band, len(v)), &wg)
	}
	wg.Wait()
}

func a_times_transp(v, u Vec) {
	x := make(Vec, len(u))
	times(x, u)
	times_trans(v, x)
}

func main() {
	flag.Parse()
	if flag.NArg() > 0 {
		n, _ = strconv.Atoi(flag.Arg(0))
	}

	u := make(Vec, n)
	v := make(Vec, n)
	for i := range u {
		u[i] = 1
		v[i] = 1
	}
	for i := 0; i < 10; i++ {
		a_times_transp(v, u)
		a_times_transp(u, v)
	}
	var vBv, vv float64
	for i, vi := range v {
		vBv += u[i] * vi
		vv += vi * vi
	}
	fmt.Printf("%0.9f\n", math.Sqrt(vBv/vv))
}
