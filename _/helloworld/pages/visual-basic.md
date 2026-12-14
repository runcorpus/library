---
url: "https://learn.microsoft.com/en-us/dotnet/visual-basic/"
title: "Hello World in Visual Basic .NET"
description: "Visual Basic wraps a .NET console greeting in a Main subroutine inside a module."
---

```vbnet
Module Hello
    Sub Main()
        System.Console.WriteLine("Hello, World!")
    End Sub
End Module
```

Create a project with `dotnet new console -lang VB -o Hello`. Replace `Hello/Program.vb` and run `dotnet run --project Hello`.
