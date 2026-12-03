/** Allow Node/tsx to import `server-only` modules used by lib/assets and lib/core-kits. */
import { register } from "node:module";
import Module from "node:module";
import { fileURLToPath } from "node:url";

// tsx compiles TypeScript to CJS, so `import "server-only"` becomes require()
// and never hits the ESM resolve hook below.
const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "server-only") return stub;
  return resolveFilename.call(this, request, parent, isMain, options);
};

register(new URL("./server-only-hooks.mjs", import.meta.url));
