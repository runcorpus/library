---
url: "https://docs.scala-lang.org/scala3/book/methods-main-methods.html"
title: "Hello World in Scala"
description: "Scala 3 marks a method as a runnable entry point with the @main annotation."
---

```scala
@main def greet(): Unit =
  println("Hello, World!")
```

Save as `Hello.scala` and run `scala-cli run Hello.scala`. Indentation groups the method body.
