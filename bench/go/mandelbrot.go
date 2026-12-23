package main

import (
	"crypto/md5"
	"fmt"
	"os"
	"strconv"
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

	pixels := make([]byte, size*chunk_size)
	for chunk_id := 0; chunk_id < size; chunk_id++ {
		ci := float64(float64(chunk_id)*inv) - 1.0
		offset := chunk_id * chunk_size
		for i := 0; i < chunk_size; i++ {
			r := mbrot8(&xloc[i], ci)
			if r > 0 {
				pixels[offset+i] = r
			}
		}
	}

	hasher := md5.New()
	hasher.Write(pixels)
	fmt.Printf("%x\n", hasher.Sum(nil))
}

func mbrot8(cr *[8]float64, ci float64) byte {
	zr := [8]float64{}
	zi := [8]float64{}
	tr := [8]float64{}
	ti := [8]float64{}
	for _i := 0; _i < 10; _i++ {
		for _j := 0; _j < 5; _j++ {
			for l := 0; l < 8; l++ {
				zi1 := float64((zr[l]+zr[l])*zi[l]) + ci
				zr1 := tr[l] - ti[l] + cr[l]
				zi[l] = zi1
				zr[l] = zr1
				tr[l] = zr1 * zr1
				ti[l] = zi1 * zi1
			}
		}
		inside := false
		for l := 0; l < 8; l++ {
			if tr[l]+ti[l] <= 4.0 {
				inside = true
				break
			}
		}
		if !inside {
			return 0
		}
	}
	accu := byte(0)
	for l := 0; l < 8; l++ {
		if tr[l]+ti[l] <= 4.0 {
			accu |= byte(0x80) >> l
		}
	}
	return accu
}
