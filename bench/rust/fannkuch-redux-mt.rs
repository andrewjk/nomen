// fannkuch-redux-mt: the concurrent variant of fannkuch-redux1.rs. The n!
// permutations split into 720 even-sized chunks (as in the Mazurov Go
// program), run as rayon tasks on the default pool (every core).

use rayon::prelude::*;

const MAX_N: usize = 16;

// One chunk of permutations [idx_min, idx_max) (idx_min even), as in the
// Mazurov Go program: unrank the first permutation, then walk the rest with
// the count-based next-permutation step. Returns (checksum, max_flips).
fn fannkuch(n: usize, fact: &[usize], idx_min: usize, idx_max: usize) -> (i64, i64) {
    let mut p = [0usize; MAX_N];
    let mut pp = [0usize; MAX_N];
    let mut count = [0usize; MAX_N];

    for i in 0..n {
        p[i] = i;
    }
    let mut idx = idx_min;
    for i in (1..n).rev() {
        let d = idx / fact[i];
        count[i] = d;
        idx %= fact[i];
        pp = p;
        for j in 0..=i {
            p[j] = if j + d <= i { pp[j + d] } else { pp[j + d - i - 1] };
        }
    }

    let mut max_flips: i64 = 1;
    let mut checksum: i64 = 0;
    let mut idx = idx_min;
    let mut sign = true;
    loop {
        let mut first = p[0];
        if first != 0 {
            let mut flips: i64 = 1;
            if p[first] != 0 {
                pp = p;
                let mut p0 = first;
                loop {
                    flips += 1;
                    let (mut i, mut j) = (1, p0 - 1);
                    while i < j {
                        pp.swap(i, j);
                        i += 1;
                        j -= 1;
                    }
                    let t = pp[p0];
                    pp[p0] = p0;
                    p0 = t;
                    if pp[p0] == 0 {
                        break;
                    }
                }
            }
            if max_flips < flips {
                max_flips = flips;
            }
            if sign {
                checksum += flips;
            } else {
                checksum -= flips;
            }
        }

        idx += 1;
        if idx == idx_max {
            break;
        }

        // Next permutation.
        if sign {
            p[0] = p[1];
            p[1] = first;
        } else {
            p.swap(1, 2);
            let mut k = 2;
            loop {
                count[k] += 1;
                if count[k] <= k {
                    break;
                }
                count[k] = 0;
                for j in 0..=k {
                    p[j] = p[j + 1];
                }
                p[k + 1] = first;
                first = p[0];
                k += 1;
            }
        }
        sign = !sign;
    }
    (checksum, max_flips)
}

fn factorials(n: usize) -> Vec<usize> {
    let mut fact = vec![1usize; n + 1];
    for i in 1..=n {
        fact[i] = fact[i - 1] * i;
    }
    fact
}

fn read_n() -> usize {
    std::env::args_os()
        .nth(1)
        .and_then(|s| s.into_string().ok())
        .and_then(|n| n.parse().ok())
        .unwrap_or(7)
}

fn main() {
    let n = read_n();
    let fact = factorials(n);
    let nchunks = 720;
    let mut chunk = (fact[n] + nchunks - 1) / nchunks;
    chunk += chunk % 2;
    let starts: Vec<usize> = (0..fact[n]).step_by(chunk).collect();
    let (checksum, max_flips) = starts
        .par_iter()
        .map(|&lo| fannkuch(n, &fact, lo, (lo + chunk).min(fact[n])))
        .reduce(|| (0, 0), |a, b| (a.0 + b.0, a.1.max(b.1)));
    println!("{}\nPfannkuchen({}) = {}", checksum, n, max_flips);
}
