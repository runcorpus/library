---
url: "https://ziglang.org/documentation/master/"
title: "Hello World in Zig"
description: "Zig's std.debug.print sends a formatted greeting to standard error."
---

```zig
const std = @import("std");

pub fn main() void {
    std.debug.print("Hello, World!\n", .{});
}
```

Run `zig run hello.zig`. The empty tuple supplies zero arguments because the format string has no placeholders.
