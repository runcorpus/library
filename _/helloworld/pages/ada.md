---
url: "https://learn.adacore.com/"
title: "Hello World in Ada"
description: "Ada calls Put_Line from Ada.Text_IO inside a named procedure."
---

```ada
with Ada.Text_IO;

procedure Hello is
begin
   Ada.Text_IO.Put_Line ("Hello, World!");
end Hello;
```

Compile with `gnatmake hello.adb` and run `./hello`. The name after `end` matches the procedure name.
