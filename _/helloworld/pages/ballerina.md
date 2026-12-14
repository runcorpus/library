---
url: "https://ballerina.io/learn/get-started/"
title: "Hello World in Ballerina"
description: "Ballerina imports the standard io module and qualifies println with a colon."
---

```ballerina
import ballerina/io;

public function main() {
    io:println("Hello, World!");
}
```

Run `bal run hello.bal`. The public main function is the entry point of the program.
