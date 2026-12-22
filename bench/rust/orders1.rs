// A sales report: the same steps as the Nomen, Go and Zig versions. Read
// orders from CSV text, total them for each customer, sort the customers by
// what they spent and format the report.
use hashbrown::HashMap;
use std::fmt::Write;

#[derive(Default)]
struct Customer {
    name: String,
    orders: i64,
    units: i64,
    cents: i64,
    largest: i64,
}

fn next(seed: &mut i64, below: i64) -> i64 {
    *seed = (*seed * 1103515245 + 12345) % 2147483648;
    (*seed / 65536) % below
}

fn make_csv(count: usize) -> String {
    let mut csv = String::from("id,customer,product,quantity,cents\n");
    let mut seed = 42;
    for id in 0..count {
        let customer = next(&mut seed, 2000);
        let product = next(&mut seed, 500);
        let quantity = next(&mut seed, 9) + 1;
        let cents = next(&mut seed, 20000) + 99;
        writeln!(csv, "{id},customer-{customer},{product},{quantity},{cents}").unwrap();
    }
    csv
}

// Lines and fields are owned strings, as `split` gives in the Nomen version.
fn split(text: &str, separator: char) -> Vec<String> {
    text.split(separator).map(str::to_string).collect()
}

fn read_orders(csv: &str) -> Vec<Customer> {
    let mut customers: Vec<Customer> = Vec::new();
    let mut places: HashMap<String, usize> = HashMap::new();
    for line in split(csv, '\n').iter().skip(1) {
        let fields = split(line, ',');
        if fields.len() == 5 {
            let name = &fields[1];
            let units: i64 = fields[3].parse().unwrap();
            let cents = units * fields[4].parse::<i64>().unwrap();
            let place = match places.get(name) {
                Some(place) => *place,
                None => {
                    places.insert(name.clone(), customers.len());
                    customers.push(Customer { name: name.clone(), ..Default::default() });
                    customers.len() - 1
                }
            };
            let c = &mut customers[place];
            c.orders += 1;
            c.units += units;
            c.cents += cents;
            if cents > c.largest {
                c.largest = cents;
            }
        }
    }
    customers
}

// Whether `a` comes before `b` in the report: more spent first, then by name.
fn before(a: &Customer, b: &Customer) -> bool {
    a.cents > b.cents || a.cents == b.cents && a.name < b.name
}

// Merge sort of the customers' places, by the report's order.
fn sort(customers: &[Customer], order: Vec<usize>) -> Vec<usize> {
    if order.len() < 2 {
        return order;
    }
    let half = order.len() / 2;
    let mut left = Vec::new();
    let mut right = Vec::new();
    for (i, place) in order.iter().enumerate() {
        if i < half {
            left.push(*place);
        } else {
            right.push(*place);
        }
    }
    let a = sort(customers, left);
    let b = sort(customers, right);
    let mut sorted = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < a.len() || j < b.len() {
        let take_left = j == b.len()
            || i < a.len() && before(&customers[a[i]], &customers[b[j]]);
        if take_left {
            sorted.push(a[i]);
            i += 1;
        } else {
            sorted.push(b[j]);
            j += 1;
        }
    }
    sorted
}

fn report(customers: &[Customer]) -> String {
    let mut text = String::new();
    let sorted = sort(customers, (0..customers.len()).collect());
    for (i, place) in sorted.iter().enumerate() {
        let c = &customers[*place];
        let spent = c.cents as f64 / 100.0;
        let average = spent / c.orders as f64;
        writeln!(
            text,
            "{:>5} {:<14} {:>6} {:>7} {:>14.2} {:>10.2}",
            i + 1, c.name, c.orders, c.units, spent, average
        )
        .unwrap();
    }
    text
}

fn main() {
    let arg = |i: usize| std::env::args().nth(i).unwrap().parse::<usize>().unwrap();
    let (count, passes) = (arg(1), arg(2));
    let csv = make_csv(count);
    let mut bytes = 0;
    for pass in 0..passes {
        let customers = read_orders(&csv);
        let text = report(&customers);
        bytes += text.len();
        if pass == passes - 1 {
            print!("{}", &text[..640.min(text.len())]);
        }
    }
    println!("{} bytes read, {} written", csv.len(), bytes);
}
