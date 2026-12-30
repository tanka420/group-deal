import { Buffer } from "buffer";

// Some browser wallet dependencies read Buffer as a global when imported.
// Keep the browser's own Web Crypto implementation.
globalThis.Buffer ??= Buffer;
