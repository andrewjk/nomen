// Shopping carts: the same steps as the Nomen, Rust and Zig versions. Each cart
// counts its items in a small map and collects their categories in a small set.
package main

import (
	"fmt"
	"os"
	"strconv"
)

const products = 512

func next(seed *int, below int) int {
	*seed = (*seed*1103515245 + 12345) % 2147483648
	return (*seed / 65536) % below
}

func cartTotal(seed *int, prices []int) int {
	counts := map[int]int{}
	shelf := next(seed, products-16)
	steps := 2 + next(seed, 14)
	for range steps {
		product := shelf + next(seed, 16)
		if next(seed, 5) == 0 {
			delete(counts, product)
		} else {
			counts[product]++
		}
	}
	categories := map[int]struct{}{}
	total := 0
	for product, count := range counts {
		total += prices[product] * count
		categories[product%7] = struct{}{}
	}
	// Two offers: one for a category, one for having the shelf's first product.
	if _, ok := categories[3]; ok {
		total -= total / 10
	}
	if counts[shelf] > 1 {
		total -= 50
	}
	return total + len(categories)
}

func main() {
	carts, _ := strconv.Atoi(os.Args[1])
	seed := 42
	prices := make([]int, products)
	for i := range prices {
		prices[i] = 100 + next(&seed, 5000)
	}
	total := 0
	for range carts {
		total += cartTotal(&seed, prices)
	}
	fmt.Println(total)
}
