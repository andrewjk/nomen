// A sales report: the same steps as the Nomen, Rust and Zig versions. Read
// orders from CSV text, total them for each customer, sort the customers by
// what they spent and format the report.
package main

import (
	"fmt"
	"os"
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
	for _, line := range strings.Split(csv, "\n")[1:] {
		fields := strings.Split(line, ",")
		if len(fields) == 5 {
			name := fields[1]
			units, _ := strconv.Atoi(fields[3])
			each, _ := strconv.Atoi(fields[4])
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
			if cents > c.largest {
				c.largest = cents
			}
		}
	}
	return customers
}

// Whether a comes before b in the report: more spent first, then by name.
func before(a, b *Customer) bool {
	return a.cents > b.cents || a.cents == b.cents && a.name < b.name
}

// Merge sort of the customers' places, by the report's order.
func sort(customers []Customer, order []int) []int {
	if len(order) < 2 {
		return order
	}
	half := len(order) / 2
	var left, right []int
	for i, place := range order {
		if i < half {
			left = append(left, place)
		} else {
			right = append(right, place)
		}
	}
	a := sort(customers, left)
	b := sort(customers, right)
	var sorted []int
	i, j := 0, 0
	for i < len(a) || j < len(b) {
		if j == len(b) || i < len(a) && before(&customers[a[i]], &customers[b[j]]) {
			sorted = append(sorted, a[i])
			i++
		} else {
			sorted = append(sorted, b[j])
			j++
		}
	}
	return sorted
}

func report(customers []Customer) string {
	var sb strings.Builder
	var order []int
	for i := range customers {
		order = append(order, i)
	}
	for i, place := range sort(customers, order) {
		c := &customers[place]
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
