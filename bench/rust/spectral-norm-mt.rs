// The Computer Language Benchmarks Game
// http://benchmarksgame.alioth.debian.org/
//
// contributed by the Rust Project Developers
// contributed by Matt Brubeck
// contributed by TeXitoi
// modified by Tung Duong
// contributed by Cristi Cobzarenco (@cristicbz)
// contributed by Andre Bogus
// contributed by Ryohei Machida
// modified to single thread version by hanabi1224
// rewritten without explicit vectors, with the same kernel as the other
// languages
//
// spectral-norm-mt: the concurrent variant of spectral-norm1.rs. Every
// matrix-vector product runs its 128-row bands as rayon tasks.

use rayon::prelude::*;

const BAND: usize = 128;

fn main() {
    let n = std::env::args()
        .nth(1)
        .and_then(|n| n.parse().ok())
        .unwrap_or(100);
    println!("{:.9}", spectralnorm(n));
}

fn spectralnorm(n: usize) -> f64 {
    let mut u = vec![1.0; n];
    let mut v = vec![0.0; n];
    let mut tmp = vec![0.0; n];

    for _ in 0..10 {
        mult_at_av(&u, &mut v, &mut tmp);
        mult_at_av(&v, &mut u, &mut tmp);
    }

    let (mut vbv, mut vv) = (0.0, 0.0);
    for (x, y) in u.iter().zip(&v) {
        vbv += x * y;
        vv += y * y;
    }
    (vbv / vv).sqrt()
}

fn mult_at_av(v: &[f64], out: &mut [f64], tmp: &mut [f64]) {
    times(v, tmp, |i, j| a(i, j));
    times(tmp, out, |i, j| a(j, i));
}

fn times(v: &[f64], out: &mut [f64], a: impl Fn(usize, usize) -> usize + Sync) {
    // Bands of 128 rows, each a rayon task; the product joins before
    // returning.
    out.par_chunks_mut(BAND).enumerate().for_each(|(b, band)| {
        for (k, slot) in band.iter_mut().enumerate() {
            let i = b * BAND + k;
            let mut sum = 0.0;
            for (j, x) in v.iter().enumerate() {
                sum += x / a(i, j) as f64;
            }
            *slot = sum;
        }
    });
}

/// The denominator of A[i, j]
#[inline]
fn a(i: usize, j: usize) -> usize {
    (i + j) * (i + j + 1) / 2 + i + 1
}
