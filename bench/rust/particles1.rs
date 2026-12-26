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
    let places = p.x.iter_mut().zip(&mut p.y);
    let speeds = p.vx.iter_mut().zip(&mut p.vy);
    for ((x, y), (vx, vy)) in places.zip(speeds) {
        *vx *= 0.999;
        *vy = (*vy - 9.8 * dt) * 0.999;
        *x += *vx * dt;
        *y += *vy * dt;
        if *x < 0.0 || *x > 1.0 {
            *vx = 0.0 - *vx;
        }
        if *y < 0.0 {
            *y = 0.0;
            *vy *= -0.8;
        }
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
