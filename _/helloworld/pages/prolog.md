---
url: "https://www.swi-prolog.org/"
title: "Hello World in Prolog"
description: "Prolog expresses a greeting as a goal that calls the writeln predicate."
---

```prolog
hello :- writeln('Hello, World!').
```

Load the file with `swipl hello.pl` and enter `hello.` at the prompt. The interpreter reports success after printing the greeting.
