// A sales report: the same steps as the Nomen, Rust and Zig versions. Read
// orders from CSV text, total them for each customer, sort the customers by
// what they spent and format the report.
package main

import (
	"cmp"
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
)

type Customer struct {
	name    string
	orders  int
	units   int
	cents   int
	largest int
}

func next(seed *int, below int) int {
	*seed = (*seed*1103515245 + 12345) % 2147483648
	return (*seed / 65536) % below
}

func makeCsv(count int) string {
	var sb strings.Builder
	sb.WriteString("id,customer,product,quantity,cents\n")
	seed := 42
	for id := 0; id < count; id++ {
		customer := next(&seed, 2000)
		product := next(&seed, 500)
		quantity := next(&seed, 9) + 1
		cents := next(&seed, 20000) + 99
		fmt.Fprintf(&sb, "%d,customer-%d,%d,%d,%d\n", id, customer, product, quantity, cents)
	}
	return sb.String()
}

func readOrders(csv string) []Customer {
	var customers []Customer
	places := map[string]int{}
	_, rows, _ := strings.Cut(csv, "\n")
	for line := range strings.Lines(rows) {
		_, rest, _ := strings.Cut(strings.TrimSuffix(line, "\n"), ",")
		name, rest, _ := strings.Cut(rest, ",")
		_, rest, _ = strings.Cut(rest, ",")
		quantity, price, _ := strings.Cut(rest, ",")
		units, _ := strconv.Atoi(quantity)
		each, _ := strconv.Atoi(price)
		cents := units * each
		place, ok := places[name]
		if !ok {
			place = len(customers)
			places[name] = place
			customers = append(customers, Customer{name: name})
		}
		c := &customers[place]
		c.orders++
		c.units += units
		c.cents += cents
		c.largest = max(c.largest, cents)
	}
	return customers
}

// Whether a comes before b in the report: more spent first, then by name.
// More spent first, then by name.
func report(customers []Customer) string {
	slices.SortFunc(customers, func(a, b Customer) int {
		if a.cents != b.cents {
			return cmp.Compare(b.cents, a.cents)
		}
		return strings.Compare(a.name, b.name)
	})
	var sb strings.Builder
	for i := range customers {
		c := &customers[i]
		spent := float64(c.cents) / 100
		average := spent / float64(c.orders)
		fmt.Fprintf(&sb, "%5d %-14s %6d %7d %14.2f %10.2f\n",
			i+1, c.name, c.orders, c.units, spent, average)
	}
	return sb.String()
}

func main() {
	count, _ := strconv.Atoi(os.Args[1])
	passes, _ := strconv.Atoi(os.Args[2])
	csv := makeCsv(count)
	bytes := 0
	for pass := 0; pass < passes; pass++ {
		text := report(readOrders(csv))
		bytes += len(text)
		if pass == passes-1 {
			fmt.Print(text[:min(640, len(text))])
		}
	}
	fmt.Printf("%d bytes read, %d written\n", len(csv), bytes)
}
