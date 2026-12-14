---
url: "https://go.dev/doc/tutorial/getting-started"
title: "Hello World in Go"
description: "Go uses package main and the fmt.Println function from the standard formatting package."
---

```go
package main

import "fmt"

func main() {
    fmt.Println("Hello, World!")
}
```

Run `go run hello.go`. The compiler builds the program and the Go tool runs it.
