import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { createAjv, formatErrors } from "../jsonschema.js";
import { getRequirement } from "../spec/requirements.js";
import type { CaseFile, ConformanceCase } from "./types.js";

const here = dirname(fileURLToPath(import.meta.url));

/** Package root (works from both `src/cases` and `dist/cases`). */
export const PACKAGE_ROOT = resolve(here, "..", "..");
export const DEFAULT_CASES_DIR = join(PACKAGE_ROOT, "cases");
export const CASE_SCHEMA_PATH = join(PACKAGE_ROOT, "schema", "case.schema.json");

export class CaseValidationError extends Error {
  constructor(
    readonly file: string,
    readonly problems: string[],
  ) {
    super(`Invalid case file ${file}:\n  ${problems.join("\n  ")}`);
    this.name = "CaseValidationError";
  }
}

let cachedValidator: ((data: unknown) => { valid: boolean; errors: string[] }) | undefined;

function caseFileValidator() {
  if (!cachedValidator) {
    const schema = JSON.parse(readFileSync(CASE_SCHEMA_PATH, "utf8"));
    const fn = createAjv().compile(schema);
    cachedValidator = (data) => {
      const valid = fn(data) as boolean;
      return { valid, errors: valid ? [] : formatErrors(fn.errors) };
    };
  }
  return cachedValidator;
}

/** Validate parsed case-file data against the schema plus cross-reference rules. */
export function validateCaseFile(data: unknown, file = "<inline>"): CaseFile {
  const { valid, errors } = caseFileValidator()(data);
  if (!valid) throw new CaseValidationError(file, errors);
  const parsed = data as CaseFile;
  const problems: string[] = [];
  for (const c of parsed.cases) {
    if (!getRequirement(c.requirement)) {
      problems.push(`${c.id}: unknown requirement ${c.requirement}`);
    }
    if (!c.id.startsWith(`${c.requirement}-`)) {
      problems.push(`${c.id}: id must start with its requirement id ${c.requirement}`);
    }
    const toolNames = new Set((c.tools ?? []).map((t) => t.name));
    if (toolNames.size !== (c.tools ?? []).length) problems.push(`${c.id}: duplicate tool names`);
    if (c.cancel?.on === "tool_started" && !c.cancel.tool) {
      problems.push(`${c.id}: cancel.on=tool_started requires cancel.tool`);
    }
    if (c.cancel?.on === "model_request" && !c.cancel.request) {
      problems.push(`${c.id}: cancel.on=model_request requires cancel.request`);
    }
    if (c.resume && !c.cancel) problems.push(`${c.id}: resume requires cancel`);
  }
  if (problems.length > 0) throw new CaseValidationError(file, problems);
  return parsed;
}

export function parseCaseFile(text: string, file = "<inline>"): CaseFile {
  let data: unknown;
  try {
    data = parseYaml(text);
  } catch (err) {
    throw new CaseValidationError(file, [`YAML parse error: ${(err as Error).message}`]);
  }
  return validateCaseFile(data, file);
}

/** Load every `*.yaml`/`*.yml` case file in a directory (or a single file). */
export function loadCases(path: string = DEFAULT_CASES_DIR): ConformanceCase[] {
  const files = statSync(path).isDirectory()
    ? readdirSync(path)
        .filter((f) => f.endsWith(".yaml") || f.endsWith(".yml"))
        .sort()
        .map((f) => join(path, f))
    : [path];
  const cases: ConformanceCase[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    for (const c of parseCaseFile(readFileSync(file, "utf8"), file).cases) {
      if (seen.has(c.id)) throw new CaseValidationError(file, [`duplicate case id ${c.id}`]);
      seen.add(c.id);
      cases.push(c);
    }
  }
  return cases;
}
