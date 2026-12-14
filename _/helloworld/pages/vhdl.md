---
url: "https://ghdl.github.io/ghdl/"
title: "Hello World in VHDL"
description: "A VHDL simulation emits a report with severity note from a process."
---

```vhdl
entity hello is
end entity;

architecture demo of hello is
begin
  process
  begin
    report "Hello, World!" severity note;
    wait;
  end process;
end architecture;
```

Run `ghdl -a hello.vhd`, `ghdl -e hello` and `ghdl -r hello`. The final wait suspends the process so it reports only once.
