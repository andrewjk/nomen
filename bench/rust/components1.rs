// Connected components of a sparse graph by label propagation, the same
// algorithm as the Nomen, Go and Zig versions.
struct Graph {
    offsets: Vec<i64>,
    targets: Vec<i64>,
}

fn build_graph(nodes: i64, degree: i64) -> Graph {
    let mut g = Graph { offsets: Vec::new(), targets: Vec::new() };
    let mut seed: i64 = 42;
    let group = 4096;
    for v in 0..nodes {
        g.offsets.push(g.targets.len() as i64);
        let base = v - v % group;
        for _ in 0..degree {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            let t = base + (seed / 65536) % group;
            if t < nodes {
                g.targets.push(t);
            }
        }
    }
    g.offsets.push(g.targets.len() as i64);
    g
}

fn propagate(g: &Graph, labels: &mut [i64]) -> i64 {
    let mut changed = 0;
    for v in 0..labels.len() {
        let mut best = labels[v];
        for &t in &g.targets[g.offsets[v] as usize..g.offsets[v + 1] as usize] {
            let l = labels[t as usize];
            if l < best {
                best = l;
                labels[v] = best;
                changed += 1;
            }
        }
    }
    changed
}

fn main() {
    let arg = |i: usize| std::env::args().nth(i).unwrap().parse::<i64>().unwrap();
    let (nodes, rounds) = (arg(1), arg(2));
    let g = build_graph(nodes, 16);
    let mut total = 0;
    for _ in 0..rounds {
        let mut labels = Vec::new();
        for v in 0..nodes {
            labels.push(v);
        }
        let mut passes = 1;
        while propagate(&g, &mut labels) > 0 {
            passes += 1;
        }
        let count = labels.iter().enumerate().filter(|(v, &l)| l == *v as i64).count() as i64;
        total += count * 1000 + passes;
    }
    println!("{} {}", g.targets.len(), total);
}
