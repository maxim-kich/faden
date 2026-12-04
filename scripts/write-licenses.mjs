// npm run licenses: writes THIRD_PARTY_NOTICES.md (see licenses.mjs). Its
// own file, since vite.config.ts loads licenses.mjs during the build this
// starts.
import { writeNotices } from "./licenses.mjs";
await writeNotices();
