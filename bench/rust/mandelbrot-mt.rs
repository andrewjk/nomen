// The Computer Language Benchmarks Game
// https://salsa.debian.org/benchmarksgame-team/benchmarksgame/
//
// contributed by Matt Watson
// contributed by TeXitoi
// contributed by Volodymyr M. Lisivka
// contributed by Michael Cicotti
// remove parallelization by hanabi1224
// rewritten without explicit vectors, with the same kernel as the other
// languages
//
// mandelbrot-mt: the concurrent variant of mandelbrot8.rs: 64 row bands,
// each a rayon task.

use rayon::prelude::*;

const MAX_ITER: usize = 50;
const VLEN: usize = 8;

#[inline(always)]
pub fn mbrot8(out: &mut u8, cr: &[f64; VLEN], ci: f64) {
    let mut zr = [0f64; VLEN];
    let mut zi = [0f64; VLEN];
    let mut tr = [0f64; VLEN];
    let mut ti = [0f64; VLEN];

    for _ in 0..MAX_ITER / 5 {
        for _ in 0..5 {
            for l in 0..VLEN {
                let zi1 = (zr[l] + zr[l]) * zi[l] + ci;
                let zr1 = tr[l] - ti[l] + cr[l];
                zi[l] = zi1;
                zr[l] = zr1;
                tr[l] = zr1 * zr1;
                ti[l] = zi1 * zi1;
            }
        }
        if !(0..VLEN).any(|l| tr[l] + ti[l] <= 4.) {
            return;
        }
    }

    *out = (0..VLEN).fold(0, |accu, l| {
        accu | if tr[l] + ti[l] <= 4. { 0x80 >> l } else { 0 }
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

    let mut xloc = vec![[0f64; VLEN]; size / VLEN];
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
                let ci = y as f64 * inv - 1.;
                out.iter_mut()
                    .enumerate()
                    .for_each(|(i, inner_out)| mbrot8(inner_out, &xloc[i], ci));
            });
        });

    let digest = md5::compute(&rows);
    println!("{:x}", digest);
}
