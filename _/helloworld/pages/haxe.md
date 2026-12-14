---
url: "https://haxe.org/"
title: "Hello World in Haxe"
description: "Haxe uses Sys.println on a system target to print a greeting without trace location details."
---

```haxe
class Hello {
    static function main() {
        Sys.println("Hello, World!");
    }
}
```

Save as `Hello.hx` and run `haxe --main Hello --interp`. The interpreter executes the static entry method.
