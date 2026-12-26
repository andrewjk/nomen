// Shopping carts: the same steps as the Nomen, Go and Zig versions. Each cart
// counts its items in a small map and collects their categories in a small set.
use hashbrown::{HashMap, HashSet};

const PRODUCTS: i64 = 512;

fn next(seed: &mut i64, below: i64) -> i64 {
    *seed = (*seed * 1103515245 + 12345) % 2147483648;
    (*seed / 65536) % below
}

fn cart_total(seed: &mut i64, prices: &[i64]) -> i64 {
    let mut counts: HashMap<i64, i64> = HashMap::new();
    let shelf = next(seed, PRODUCTS - 16);
    let steps = 2 + next(seed, 14);
    for _ in 0..steps {
        let product = shelf + next(seed, 16);
        if next(seed, 5) == 0 {
            counts.remove(&product);
        } else {
            *counts.entry(product).or_insert(0) += 1;
        }
    }
    let categories: HashSet<i64> = counts.keys().map(|product| product % 7).collect();
    let mut total: i64 = counts.iter().map(|(&product, count)| prices[product as usize] * count).sum();
    // Two offers: one for a category, one for having the shelf's first product.
    if categories.contains(&3) {
        total -= total / 10;
    }
    if counts.get(&shelf).is_some_and(|&count| count > 1) {
        total -= 50;
    }
    total + categories.len() as i64
}

fn main() {
    let carts: usize = std::env::args().nth(1).unwrap().parse().unwrap();
    let mut seed = 42;
    let prices: Vec<i64> = (0..PRODUCTS).map(|_| 100 + next(&mut seed, 5000)).collect();
    let total: i64 = (0..carts).map(|_| cart_total(&mut seed, &prices)).sum();
    println!("{total}");
}
