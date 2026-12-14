---
url: "https://documentation.sas.com/"
title: "Hello World in SAS"
description: "A SAS DATA step writes the greeting to the log without building a data set."
---

```sas
data _null_;
    put "Hello, World!";
run;
```

Submit the step in SAS Studio and open the log. The special name `_null_` suppresses data set creation.
