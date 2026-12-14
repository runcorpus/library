---
url: "https://gnucobol.sourceforge.io/"
title: "Hello World in COBOL"
description: "Free-format COBOL uses DISPLAY in the procedure division to write a line."
---

```cobol
IDENTIFICATION DIVISION.
PROGRAM-ID. HELLO.
PROCEDURE DIVISION.
    DISPLAY "Hello, World!"
    STOP RUN.
```

Build with `cobc -free -x -o hello hello.cob` using GnuCOBOL, then run `./hello`. The identification division names the program.
