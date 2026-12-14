---
url: "https://www.postgresql.org/docs/current/plpgsql-errors-and-messages.html"
title: "Hello World in PL/pgSQL"
description: "PostgreSQL sends a greeting as a diagnostic notice from an anonymous PL/pgSQL block."
---

```sql
DO $$
BEGIN
    RAISE NOTICE 'Hello, World!';
END;
$$;
```

Run this block in `psql` with notices enabled. The dollar quotes delimit the procedural code.
