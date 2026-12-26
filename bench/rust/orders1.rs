// A sales report: the same steps as the Nomen, Go and Zig versions. Read
// orders from CSV text, total them for each customer, sort the customers by
// what they spent and format the report.
use hashbrown::HashMap;
use std::fmt::Write;

#[derive(Default)]
struct Customer<'a> {
    name: &'a str,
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

fn read_orders(csv: &str) -> Vec<Customer<'_>> {
    let mut customers: Vec<Customer> = Vec::new();
    let mut places: HashMap<&str, usize> = HashMap::new();
    for line in csv.lines().skip(1) {
        let mut fields = line.split(',');
        let name = fields.nth(1).unwrap();
        let units: i64 = fields.nth(1).unwrap().parse().unwrap();
        let cents = units * fields.next().unwrap().parse::<i64>().unwrap();
        let place = *places.entry(name).or_insert_with(|| {
            customers.push(Customer { name, ..Default::default() });
            customers.len() - 1
        });
        let c = &mut customers[place];
        c.orders += 1;
        c.units += units;
        c.cents += cents;
        c.largest = c.largest.max(cents);
    }
    customers
}

// More spent first, then by name.
fn report(customers: &mut [Customer]) -> String {
    customers.sort_unstable_by(|a, b| b.cents.cmp(&a.cents).then_with(|| a.name.cmp(b.name)));
    let mut text = String::new();
    for (i, c) in customers.iter().enumerate() {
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
        let mut customers = read_orders(&csv);
        let text = report(&mut customers);
        bytes += text.len();
        if pass == passes - 1 {
            print!("{}", &text[..640.min(text.len())]);
        }
    }
    println!("{} bytes read, {} written", csv.len(), bytes);
}
