use std::fs;

// Workload (same as the Nomen version): parse + serialize once and print the
// serialized length, then parse + serialize n more times, dropping each
// document, and print the summed lengths. Earlier versions kept all n
// documents alive, serialized them as one array and md5-hashed it, which
// measured a different (retaining) workload than Nomen's.
fn main() -> anyhow::Result<()> {
    let file_name = std::env::args_os()
        .nth(1)
        .and_then(|s| s.into_string().ok())
        .unwrap_or("sample.json".to_string());
    let n = std::env::args_os()
        .nth(2)
        .and_then(|s| s.into_string().ok())
        .and_then(|s| s.parse().ok())
        .unwrap_or(10);
    let json_str = fs::read_to_string(&file_name)?;
    let doc: serde_json::Value = serde_json::from_str(&json_str)?;
    println!("{}", serde_json::to_vec(&doc)?.len());
    let mut total = 0usize;
    for _i in 0..n {
        let doc: serde_json::Value = serde_json::from_str(&json_str)?;
        total += serde_json::to_vec(&doc)?.len();
    }
    println!("{}", total);
    Ok(())
}
