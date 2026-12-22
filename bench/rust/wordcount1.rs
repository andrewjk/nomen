// Word frequencies: the same steps as the Nomen, Go and Zig versions. Each
// pass lower-cases the text, splits it into words and counts each one in a map.
use hashbrown::HashMap;

fn next(seed: &mut i64, below: i64) -> i64 {
    *seed = (*seed * 1103515245 + 12345) % 2147483648;
    (*seed / 65536) % below
}

// The word for a number: two letters for each digit in base 20.
fn append_word(text: &mut String, number: i64, capital: bool) {
    let first = b"bcdfghjklmnprstvwzbd";
    let second = b"aeiouaeiouaeiouaeiou";
    let mut n = number;
    let mut upper = capital;
    loop {
        let d = (n % 20) as usize;
        let c = first[d];
        text.push(if upper { c - 32 } else { c } as char);
        upper = false;
        text.push(second[d] as char);
        n /= 20;
        if n == 0 {
            return;
        }
    }
}

fn make_text(words: usize) -> String {
    let mut text = String::new();
    let mut seed = 42;
    for i in 0..words {
        let number = next(&mut seed, 8000) * next(&mut seed, 8000) / 8000;
        append_word(&mut text, number, i % 12 == 0);
        text.push_str(if i % 12 == 11 {
            ".\n"
        } else if i % 5 == 4 {
            ", "
        } else {
            " "
        });
    }
    text
}

#[derive(Default)]
struct Counts {
    words: Vec<String>,
    counts: HashMap<String, i64>,
}

impl Counts {
    fn add(&mut self, word: String) {
        if !self.counts.contains_key(&word) {
            self.words.push(word.clone());
        }
        *self.counts.entry(word).or_insert(0) += 1;
    }
}

fn count_words(text: &str) -> Counts {
    let mut found = Counts::default();
    let lower = text.to_ascii_lowercase();
    let mut start = 0;
    for (i, c) in lower.bytes().enumerate() {
        if c < b'a' || c > b'z' {
            if start < i {
                found.add(lower[start..i].to_string());
            }
            start = i + 1;
        }
    }
    if start < lower.len() {
        found.add(lower[start..].to_string());
    }
    found
}

// The most frequent words, by count and then alphabetically.
fn print_top(found: &Counts, top: usize) {
    let mut last_count = i64::MAX;
    let mut last = "";
    for _ in 0..top {
        let mut best = 0;
        let mut best_word = "";
        for word in &found.words {
            let count = *found.counts.get(word).unwrap_or(&0);
            let after = count < last_count || count == last_count && word.as_str() > last;
            if after && (count > best || count == best && word.as_str() < best_word) {
                best = count;
                best_word = word;
            }
        }
        println!("{} {}", best_word, best);
        last_count = best;
        last = best_word;
    }
}

fn main() {
    let arg = |i: usize| std::env::args().nth(i).unwrap().parse::<usize>().unwrap();
    let (words, passes) = (arg(1), arg(2));
    let text = make_text(words);
    let mut distinct = 0;
    for _ in 1..passes {
        distinct += count_words(&text).words.len();
    }
    let found = count_words(&text);
    print_top(&found, 10);
    println!("{} bytes, {} words", text.len(), distinct + found.words.len());
}
