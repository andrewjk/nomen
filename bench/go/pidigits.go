// pidigits: the same spigot formulation as the Rust (pidigits1.rs), Zig and
// Nomen versions: n1/n2/d state, two divisions per step, on math/big.
//
// The Benchmarks Game "#2" Go program this replaces used a different
// formulation (accum/numer/denom, which divides only after a term passes
// the `accum > numer` test), so it did less work than the other languages.

package main

import (
	"bufio"
	"fmt"
	"math/big"
	"os"
	"strconv"
)

func main() {
	digitsToPrint := 27
	if len(os.Args) > 1 {
		digitsToPrint, _ = strconv.Atoi(os.Args[1])
	}

	w := bufio.NewWriter(os.Stdout)
	defer w.Flush()

	k := big.NewInt(1)
	n1 := big.NewInt(4)
	n2 := big.NewInt(3)
	d := big.NewInt(1)
	u := new(big.Int)
	v := new(big.Int)
	t := new(big.Int)
	k2 := new(big.Int)
	ten := big.NewInt(10)
	one := big.NewInt(1)
	two := big.NewInt(2)

	digitsPrinted := 0
	for {
		u.Quo(n1, d)
		v.Quo(n2, d)
		if u.Cmp(v) == 0 {
			fmt.Fprint(w, u.String())
			digitsPrinted++
			mod := digitsPrinted % 10
			if mod == 0 {
				fmt.Fprintf(w, "\t:%d\n", digitsPrinted)
			}
			if digitsPrinted >= digitsToPrint {
				if mod > 0 {
					for i := 0; i < 10-mod; i++ {
						w.WriteByte(' ')
					}
					fmt.Fprintf(w, "\t:%d\n", digitsPrinted)
				}
				return
			}
			// to_minus = u * 10 * d; n1 = n1*10 - to_minus; n2 = n2*10 - to_minus
			t.Mul(u, ten)
			t.Mul(t, d)
			n1.Mul(n1, ten)
			n1.Sub(n1, t)
			n2.Mul(n2, ten)
			n2.Sub(n2, t)
		} else {
			// u = n1*(2k-1); v = n2*2; w = n1*(k-1); n1 = u+v
			k2.Lsh(k, 1)
			u.Sub(k2, one)
			u.Mul(n1, u)
			v.Mul(n2, two)
			t.Sub(k, one)
			t.Mul(n1, t)
			n1.Add(u, v)
			// u = n2*(k+2); n2 = w+u; d = d*(2k+1); k = k+1
			u.Add(k, two)
			u.Mul(n2, u)
			n2.Add(t, u)
			k2.Add(k2, one)
			d.Mul(d, k2)
			k.Add(k, one)
		}
	}
}
