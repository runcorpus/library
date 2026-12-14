---
url: "https://docs.soliditylang.org/"
title: "Hello World in Solidity"
description: "A Solidity smart contract returns a greeting from a pure function without reading blockchain state."
---

```solidity
pragma solidity ^0.8.0;

contract Hello {
    function greet() public pure returns (string memory) {
        return "Hello, World!";
    }
}
```

Compile with a Solidity 0.8 compiler in Remix. Deploy to the local Remix VM and call `greet`. The greeting is the return value.
