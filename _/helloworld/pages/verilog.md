---
url: "https://steveicarus.github.io/iverilog/"
title: "Hello World in Verilog"
description: "A Verilog simulation calls the $display system task once in an initial block."
---

```verilog
module hello;
  initial begin
    $display("Hello, World!");
  end
endmodule
```

Compile using `iverilog -o hello hello.v` and run `vvp hello`. The simulation ends when it runs out of events.
