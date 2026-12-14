---
url: "https://fortran-lang.org/"
title: "Hello World in Fortran"
description: "Fortran uses an explicit character format to print a greeting without leading padding."
---

```fortran
program hello
  implicit none
  print '(A)', 'Hello, World!'
end program hello
```

Compile with `gfortran hello.f90 -o hello` and run `./hello`. The `A` edit descriptor prints character data.
