---
url: "https://www.nasm.us/"
title: "Hello World in x86-64 assembly"
description: "Linux x86-64 assembly calls the write system call directly to send bytes to standard output."
---

```nasm
section .rodata
    text db "Hello, World!", 10
    length equ $ - text
section .text
    global _start
_start:
    mov eax, 1
    mov edi, 1
    lea rsi, [rel text]
    mov edx, length
    syscall
    mov eax, 60
    xor edi, edi
    syscall
```

On x86-64 Linux, run `nasm -f elf64 hello.asm` and `ld -o hello hello.o`, then `./hello`. The second system call exits with status zero.
