import { Buffer } from "buffer";
import { config } from "zod/v4/core";

// Configure before the wallet SDKs construct schemas. Even a caught dynamic
// compilation probe triggers a violation on pages with a strict script CSP.
config({ jitless: true });

// Some browser wallet dependencies read Buffer as a global when imported.
// Keep the browser's own Web Crypto implementation.
globalThis.Buffer ??= Buffer;
