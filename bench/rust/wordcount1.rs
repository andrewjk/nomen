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

// How often each word of a lower-case text occurs.
fn count_words(text: &str) -> HashMap<&str, i64> {
    let mut counts = HashMap::new();
    for word in text.split(|c: char| !c.is_ascii_lowercase()).filter(|w| !w.is_empty()) {
        *counts.entry(word).or_insert(0) += 1;
    }
    counts
}

// The most frequent words, by count and then alphabetically.
fn print_top(counts: HashMap<&str, i64>, top: usize) {
    let mut entries: Vec<_> = counts.into_iter().collect();
    entries.sort_unstable_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    for (word, count) in entries.iter().take(top) {
        println!("{word} {count}");
    }
}

fn main() {
    let arg = |i: usize| std::env::args().nth(i).unwrap().parse::<usize>().unwrap();
    let (words, passes) = (arg(1), arg(2));
    let text = make_text(words);
    let mut distinct = 0;
    for _ in 1..passes {
        distinct += count_words(&text.to_ascii_lowercase()).len();
    }
    let lower = text.to_ascii_lowercase();
    let counts = count_words(&lower);
    distinct += counts.len();
    print_top(counts, 10);
    println!("{} bytes, {} words", text.len(), distinct);
}
