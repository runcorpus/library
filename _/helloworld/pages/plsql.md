---
url: "https://docs.oracle.com/en/database/oracle/oracle-database/"
title: "Hello World in PL/SQL"
description: "Oracle PL/SQL writes to a server output buffer with DBMS_OUTPUT.PUT_LINE."
---

```sql
BEGIN
    DBMS_OUTPUT.PUT_LINE('Hello, World!');
END;
/
```

In SQL*Plus, enter `SET SERVEROUTPUT ON` first. Paste the block including the slash on its own line to execute it.
