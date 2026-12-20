// mandelbrot-mt: the concurrent variant of mandelbrot.go: 64 row bands,
// one goroutine each.

package main

import (
	"crypto/md5"
	"fmt"
	"os"
	"strconv"
	"sync"
)

func main() {
	size := 200
	if len(os.Args) > 1 {
		if _size, err := strconv.Atoi(os.Args[1]); err == nil {
			size = _size
		}
	}
	size = (size + 7) / 8 * 8
	chunk_size := size / 8
	inv := 2.0 / float64(size)
	xloc := make([][8]float64, chunk_size)
	// float64(...) rounds each product: without it Go fuses the multiply and
	// the subtraction on arm64, and some pixels differ from the other versions.
	for i := 0; i < size; i++ {
		xloc[i/8][i%8] = float64(float64(i)*inv) - 1.5
	}
	fmt.Printf("P4\n%d %d\n", size, size)

	// 64 row bands, one goroutine each, on every core (GOMAXPROCS default).
	pixels := make([]byte, size*chunk_size)
	const nbands = 64
	bandRows := (size + nbands - 1) / nbands
	var wg sync.WaitGroup
	for y0 := 0; y0 < size; y0 += bandRows {
		y1 := y0 + bandRows
		if y1 > size {
			y1 = size
		}
		wg.Add(1)
		go func(y0, y1 int) {
			defer wg.Done()
			for chunk_id := y0; chunk_id < y1; chunk_id++ {
				ci := float64(float64(chunk_id)*inv) - 1.0
				offset := chunk_id * chunk_size
				for i := 0; i < chunk_size; i++ {
					r := mbrot8(&xloc[i], ci)
					if r > 0 {
						pixels[offset+i] = r
					}
				}
			}
		}(y0, y1)
	}
	wg.Wait()

	hasher := md5.New()
	hasher.Write(pixels)
	fmt.Printf("%x\n", hasher.Sum(nil))
}

func mbrot8(cr *[8]float64, civ float64) byte {
	ci := [8]float64{civ, civ, civ, civ, civ, civ, civ, civ}
	zr := [8]float64{}
	zi := [8]float64{}
	tr := [8]float64{}
	ti := [8]float64{}
	absz := [8]float64{}
	tmp := [8]float64{}
	for _i := 0; _i < 10; _i++ {
		for _j := 0; _j < 5; _j++ {
			add(&zr, &zr, &tmp)
			mul(&tmp, &zi, &tmp)
			add(&tmp, &ci, &zi)

			minus(&tr, &ti, &tmp)
			add(&tmp, cr, &zr)

			mul(&zr, &zr, &tr)
			mul(&zi, &zi, &ti)
		}
		add(&tr, &ti, &absz)
		terminate := true
		for i := 0; i < 8; i++ {
			if absz[i] <= 4.0 {
				terminate = false
				break
			}
		}
		if terminate {
			return 0
		}
	}
	accu := byte(0)
	for i := 0; i < 8; i++ {
		if absz[i] <= 4.0 {
			accu |= byte(0x80) >> i
		}
	}
	return accu
}

func add(a, b, r *[8]float64) {
	for i := 0; i < 8; i++ {
		r[i] = a[i] + b[i]
	}
}

func minus(a, b, r *[8]float64) {
	for i := 0; i < 8; i++ {
		r[i] = a[i] - b[i]
	}
}

func mul(a, b, r *[8]float64) {
	for i := 0; i < 8; i++ {
		r[i] = a[i] * b[i]
	}
}
