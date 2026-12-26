use hashbrown::HashMap;
use std::hash::Hash;

const NONE: usize = usize::MAX;

struct Node<K, V> {
    prev: usize,
    next: usize,
    key: K,
    value: V,
}

struct LCG {
    seed: u32,
}

impl LCG {
    pub fn new(seed: u32) -> Self {
        Self { seed }
    }

    pub fn next(&mut self) -> u32 {
        self.lcg();
        self.seed
    }

    fn lcg(&mut self) {
        const A: u32 = 1103515245;
        const C: u32 = 12345;
        const M: u32 = 1 << 31;
        let (v, _) = A.overflowing_mul(self.seed);
        let (v, _) = v.overflowing_add(C);
        self.seed = v % M
    }
}

// The entries live in one Vec and link to each other by index.
struct LRU<K, V> {
    size: usize,
    places: HashMap<K, usize>,
    nodes: Vec<Node<K, V>>,
    head: usize,
    tail: usize,
}

impl<K: Eq + Hash + Copy, V: Copy> LRU<K, V> {
    fn new(size: usize) -> Self {
        Self {
            size,
            places: HashMap::with_capacity(size),
            nodes: Vec::with_capacity(size),
            head: NONE,
            tail: NONE,
        }
    }

    fn unlink(&mut self, at: usize) {
        let Node { prev, next, .. } = self.nodes[at];
        match self.nodes.get_mut(prev) {
            Some(node) => node.next = next,
            None => self.head = next,
        }
        match self.nodes.get_mut(next) {
            Some(node) => node.prev = prev,
            None => self.tail = prev,
        }
    }

    fn push_back(&mut self, at: usize) {
        self.nodes[at].prev = self.tail;
        self.nodes[at].next = NONE;
        match self.nodes.get_mut(self.tail) {
            Some(node) => node.next = at,
            None => self.head = at,
        }
        self.tail = at;
    }

    fn get(&mut self, key: &K) -> Option<V> {
        let at = *self.places.get(key)?;
        self.unlink(at);
        self.push_back(at);
        Some(self.nodes[at].value)
    }

    fn put(&mut self, key: K, value: V) {
        if let Some(&at) = self.places.get(&key) {
            self.nodes[at].value = value;
            self.unlink(at);
            self.push_back(at);
        } else if self.nodes.len() == self.size {
            let at = self.head;
            self.places.remove(&self.nodes[at].key);
            self.nodes[at].key = key;
            self.nodes[at].value = value;
            self.unlink(at);
            self.push_back(at);
            self.places.insert(key, at);
        } else {
            let at = self.nodes.len();
            self.nodes.push(Node { prev: NONE, next: NONE, key, value });
            self.push_back(at);
            self.places.insert(key, at);
        }
    }
}

fn main() {
    let size = std::env::args_os()
        .nth(1)
        .and_then(|s| s.into_string().ok())
        .and_then(|n| n.parse().ok())
        .unwrap_or(100);
    let n = std::env::args_os()
        .nth(2)
        .and_then(|s| s.into_string().ok())
        .and_then(|n| n.parse().ok())
        .unwrap_or(10000);
    let modular = size as u32 * 10;
    let mut rng0 = LCG::new(0);
    let mut rng1 = LCG::new(1);
    let mut lru = LRU::new(size);
    let mut hit = 0;
    let mut missed = 0;
    for _i in 0..n {
        let n0 = rng0.next() % modular;
        lru.put(n0, n0);
        let n1 = rng1.next() % modular;
        if let Some(_) = lru.get(&n1) {
            hit += 1;
        } else {
            missed += 1;
        }
    }
    println!("{hit}\n{missed}");
}
