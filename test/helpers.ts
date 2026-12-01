import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DIST_CLI = resolve(ROOT, "dist/cli.js");
export const DIST_REFERENCE_CLI = resolve(ROOT, "dist/harnesses/reference/cli.js");
