---
url: "https://kotlinlang.org/"
title: "Hello World in Kotlin"
description: "Kotlin allows a top-level main function and a direct call to println on the JVM."
---

```kotlin
fun main() {
    println("Hello, World!")
}
```

Compile with `kotlinc hello.kt -include-runtime -d hello.jar`. Run the resulting archive with `java -jar hello.jar`.
