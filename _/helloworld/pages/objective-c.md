---
url: "https://developer.apple.com/library/archive/documentation/Cocoa/Conceptual/ProgrammingWithObjectiveC/Introduction/Introduction.html"
title: "Hello World in Objective-C"
description: "Objective-C reads UTF-8 text from a Foundation NSString and passes it to C's puts."
---

```objective-c
#import <Foundation/Foundation.h>
#include <stdio.h>

int main(void) {
    @autoreleasepool {
        puts([@"Hello, World!" UTF8String]);
    }
    return 0;
}
```

On macOS, compile with `clang hello.m -framework Foundation -o hello` and run `./hello`. Square brackets send a message to the string object.
