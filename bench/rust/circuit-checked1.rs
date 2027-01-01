// Simulates a logic circuit, 64 test cases at a time: an n-bit multiplier made
// of NAND gates. The same circuit as the Nomen, Go and Zig versions.
const MAX_WIRES: usize = 10000;

#[derive(Clone, Copy)]
struct Gate {
    a: u32,
    b: u32,
    result: u32,
}

#[derive(Default)]
struct Circuit {
    gates: Vec<Gate>,
    levels: Vec<usize>,
    outputs: Vec<u32>,
}

impl Circuit {
    fn wire(&mut self, level: usize) -> u32 {
        assert!(self.levels.len() < MAX_WIRES, "too many wires");
        self.levels.push(level);
        self.levels.len() as u32 - 1
    }

    fn nand(&mut self, a: u32, b: u32) -> u32 {
        let level = self.levels[a as usize].max(self.levels[b as usize]) + 1;
        let result = self.wire(level);
        self.gates.push(Gate { a, b, result });
        result
    }

    fn and(&mut self, a: u32, b: u32) -> u32 {
        let n = self.nand(a, b);
        self.nand(n, n)
    }

    // A full adder: nine gates giving the sum and the carry.
    fn add(&mut self, a: u32, b: u32, c: u32) -> (u32, u32) {
        let ab = self.nand(a, b);
        let (left, right) = (self.nand(a, ab), self.nand(b, ab));
        let half = self.nand(left, right);
        let hc = self.nand(half, c);
        let (left, right) = (self.nand(half, hc), self.nand(c, hc));
        let sum = self.nand(left, right);
        (sum, self.nand(ab, hc))
    }

    // The gates in order of level, so that each depends only on earlier levels.
    fn by_level(&self) -> Vec<Gate> {
        let mut sorted = self.gates.clone();
        sorted.sort_by_key(|g| self.levels[g.result as usize]);
        sorted
    }
}

// Wires 0..n and n..2n are the inputs, and wire 2n is always 0.
fn multiplier(n: usize) -> Circuit {
    let mut c = Circuit::default();
    let a: Vec<u32> = (0..n).map(|_| c.wire(0)).collect();
    let b: Vec<u32> = (0..n).map(|_| c.wire(0)).collect();
    let zero = c.wire(0);
    // Add up the rows of a long multiplication, one bit of b at a time.
    c.outputs = vec![zero; 2 * n];
    for i in 0..n {
        let mut carry = zero;
        for j in 0..n {
            let product = c.and(a[j], b[i]);
            let (sum, next) = c.add(c.outputs[i + j], product, carry);
            c.outputs[i + j] = sum;
            carry = next;
        }
        c.outputs[i + n] = carry;
    }
    c
}

fn run(gates: &[Gate], wires: &mut [i64]) {
    for g in gates {
        wires[g.result as usize] = !(wires[g.a as usize] & wires[g.b as usize]);
    }
}

fn main() {
    let arg = |i: usize| std::env::args().nth(i).unwrap().parse::<usize>().unwrap();
    let (n, batches) = (arg(1), arg(2));
    let c = multiplier(n);
    let gates = c.by_level();
    let mut wires = vec![0i64; MAX_WIRES];
    let mut seed: i64 = 42;
    let mut checksum: i64 = 0;
    for _ in 0..batches {
        for wire in &mut wires[..2 * n] {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            *wire = seed ^ (seed >> 32);
        }
        run(&gates, &mut wires);
        for &w in &c.outputs {
            checksum = checksum.wrapping_mul(31).wrapping_add(wires[w as usize]);
        }
    }
    // Check the last batch against ordinary multiplication.
    let mut wrong = 0;
    for test in 0..64 {
        let bit = |w: usize| (wires[w] >> test) & 1;
        let a: i64 = (0..n).map(|i| bit(i) << i).sum();
        let b: i64 = (0..n).map(|i| bit(i + n) << i).sum();
        let product: i64 = (0..2 * n).map(|i| bit(c.outputs[i] as usize) << i).sum();
        if a * b != product {
            wrong += 1;
        }
    }
    println!("{} gates, {} wrong, checksum {}", gates.len(), wrong, checksum);
}
