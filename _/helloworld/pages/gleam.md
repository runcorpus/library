---
url: "https://tour.gleam.run/basics/hello-world/"
title: "Hello World in Gleam"
description: "Gleam imports gleam/io and exposes a public main function that calls io.println."
---

```gleam
import gleam/io

pub fn main() {
  io.println("Hello, World!")
}
```

Paste the code into the interactive Gleam tour, or put it in the entry module of a project and run `gleam run`.
