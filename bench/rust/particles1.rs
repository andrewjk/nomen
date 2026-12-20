// A particle system stored as parallel arrays, the same steps as the Nomen,
// Go and Zig versions.
#[derive(Default)]
struct Particles {
    x: Vec<f64>,
    y: Vec<f64>,
    vx: Vec<f64>,
    vy: Vec<f64>,
}

fn build(count: usize) -> Particles {
    let mut p = Particles::default();
    let mut seed: i64 = 42;
    let mut next = || {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        seed as f64 / 2147483648.0
    };
    for _ in 0..count {
        p.x.push(next());
        p.y.push(next());
        p.vx.push(next() - 0.5);
        p.vy.push(0.0);
    }
    p
}

fn step(p: &mut Particles, dt: f64) {
    let mut i = 0;
    while i < p.x.len() && i < p.y.len() && i < p.vx.len() && i < p.vy.len() {
        p.vx[i] = p.vx[i] * 0.999;
        p.vy[i] = (p.vy[i] - 9.8 * dt) * 0.999;
        p.x[i] = p.x[i] + p.vx[i] * dt;
        p.y[i] = p.y[i] + p.vy[i] * dt;
        if p.x[i] < 0.0 || p.x[i] > 1.0 {
            p.vx[i] = 0.0 - p.vx[i];
        }
        if p.y[i] < 0.0 {
            p.y[i] = 0.0;
            p.vy[i] = p.vy[i] * -0.8;
        }
        i += 1;
    }
}

fn main() {
    let arg = |i: usize| std::env::args().nth(i).unwrap().parse::<usize>().unwrap();
    let (count, steps) = (arg(1), arg(2));
    let mut p = build(count);
    for _ in 0..steps {
        step(&mut p, 0.001);
    }
    let mut sum = 0.0;
    for y in &p.y {
        sum += y;
    }
    println!("{}", (sum * 1000.0) as i64);
}
