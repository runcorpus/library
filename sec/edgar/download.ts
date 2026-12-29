import { bulk } from "../_lib/bulk";
import { prepareIndexes } from "../_lib/indexes";

// The Actions preflight has already checked every quarterly master index.
if (!process.env.SEC_BULK_CACHE) await prepareIndexes();
await bulk("submissions");
