---
url: "https://doc.rust-lang.org/rust-by-example/hello/print.html"
title: "Hello World in Rust"
description: "Rust uses the println! macro in a compiled program with ownership-based memory safety."
---

```rust
fn main() {
    println!("Hello, World!");
}
```

Compile with `rustc hello.rs` and run `./hello`. The exclamation mark identifies a macro invocation.
