// The Computer Language Benchmarks Game
// https://salsa.debian.org/benchmarksgame-team/benchmarksgame/
//
// contributed by Matt Watson
// contributed by TeXitoi
// contributed by Volodymyr M. Lisivka
// contributed by Michael Cicotti
// remove parallelization by hanabi1224
//
// mandelbrot-mt: the concurrent variant of mandelbrot8.rs: 64 row bands,
// each a rayon task.

use rayon::prelude::*;
use generic_array::typenum::consts::U8;
use numeric_array::NumericArray as Arr;

// [f64;8]
type Vecf64 = Arr<f64, U8>;
type Constf64 = numeric_array::NumericConstant<f64>;

const MAX_ITER: usize = 50;
const VLEN: usize = 8;

#[inline(always)]
pub fn mbrot8(out: &mut u8, cr: Vecf64, ci: Constf64) {
    let mut zr = Arr::splat(0f64);
    let mut zi = Arr::splat(0f64);
    let mut tr = Arr::splat(0f64);
    let mut ti = Arr::splat(0f64);
    let mut absz = Arr::splat(0f64);

    for _ in 0..MAX_ITER / 5 {
        for _ in 0..5 {
            zi = (zr + zr) * zi + ci;
            zr = tr - ti + cr;
            tr = zr * zr;
            ti = zi * zi;
        }

        absz = tr + ti;
        if absz.iter().all(|&t| t > 4.) {
            return;
        }
    }

    *out = absz.iter().enumerate().fold(0, |accu, (i, &t)| {
        accu | if t <= 4. { 0x80 >> i } else { 0 }
    });
}

fn main() {
    let size = std::env::args()
        .nth(1)
        .and_then(|n| n.parse().ok())
        .unwrap_or(200);
    // Round size to multiple of 8
    let size = (size + VLEN - 1) / VLEN * VLEN;

    let inv = 2. / size as f64;

    let mut xloc = vec![Arr::splat(0f64); size / VLEN];
    for i in 0..size {
        xloc[i / VLEN][i % VLEN] = i as f64 * inv - 1.5;
    }

    println!("P4\n{} {}", size, size);

    let mut rows = vec![0; size * size / VLEN];
    // 64 row bands, each a rayon task on the default pool (every core).
    let row_bytes = size / VLEN;
    let band_rows = (size + 63) / 64;
    rows.par_chunks_mut(band_rows * row_bytes)
        .enumerate()
        .for_each(|(b, band)| {
            band.chunks_mut(row_bytes).enumerate().for_each(|(r, out)| {
                let y = b * band_rows + r;
                let ci = numeric_array::NumericConstant(y as f64 * inv - 1.);
                out.iter_mut()
                    .enumerate()
                    .for_each(|(i, inner_out)| mbrot8(inner_out, xloc[i], ci));
            });
        });

    let digest = md5::compute(&rows);
    println!("{:x}", digest);
}
