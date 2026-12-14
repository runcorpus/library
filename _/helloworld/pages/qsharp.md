---
url: "https://learn.microsoft.com/en-us/azure/quantum/"
title: "Hello World in Q#"
description: "A Q# operation uses Message to send a greeting to the host of a quantum program."
---

```qsharp
namespace Greeting {
    @EntryPoint()
    operation Main() : Unit {
        Message("Hello, World!");
    }
}
```

Save as `Hello.qs` in Visual Studio Code with the Quantum Development Kit. Run the entry point locally. This operation needs no qubits.
