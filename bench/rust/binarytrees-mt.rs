// binarytrees-mt: the concurrent variant of binarytrees5.rs. Each depth's
// batch is a rayon task on the default pool (every core).

use rayon::prelude::*;

struct TreeNode {
    l: Option<Box<TreeNode>>,
    r: Option<Box<TreeNode>>,
}

impl TreeNode {
    fn check(&self) -> i32 {
        let mut ret = 1;
        if let Some(l) = &self.l {
            ret += l.check();
        }
        if let Some(r) = &self.r {
            ret += r.check();
        }
        ret
    }

    fn create<'r>(depth: i32) -> Box<TreeNode> {
        if depth > 0 {
            Box::new(TreeNode {
                l: Some(Self::create(depth - 1)),
                r: Some(Self::create(depth - 1)),
            })
        } else {
            Box::new(TreeNode { l: None, r: None })
        }
    }
}

const MIN_DEPTH: i32 = 4;

fn main() {
    let n = std::env::args_os()
        .nth(1)
        .and_then(|s| s.into_string().ok())
        .and_then(|n| n.parse().ok())
        .unwrap_or(10);

    let max_depth = if MIN_DEPTH + 2 > n { MIN_DEPTH + 2 } else { n };
    {
        let depth = max_depth + 1;
        let tree = TreeNode::create(max_depth + 1);

        println!("stretch tree of depth {}\t check: {}", depth, tree.check());
    }

    let long_lived_tree = TreeNode::create(max_depth);

    // Each depth's batch is an independent rayon task (each does about the
    // same work: 2^(max+min) nodes); results print in depth order.
    let depths: Vec<i32> = (MIN_DEPTH..max_depth + 1).step_by(2).collect();
    let checks: Vec<(i32, i32)> = depths
        .par_iter()
        .map(|&d| {
            let iterations = 1 << ((max_depth - d + MIN_DEPTH) as u32);
            let mut chk = 0;
            for _i in 0..iterations {
                let a = TreeNode::create(d);
                chk += a.check();
            }
            (iterations, chk)
        })
        .collect();
    for (k, (iterations, chk)) in checks.iter().enumerate() {
        println!("{}\t trees of depth {}\t check: {}", iterations, depths[k], chk)
    }

    println!(
        "long lived tree of depth {}\t check: {}",
        max_depth,
        long_lived_tree.check()
    );
}
