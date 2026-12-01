import type { ErrorObject, ValidateFunction } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { JsonSchema } from "./types.js";

/** Create a JSON Schema 2020-12 validator instance (non-strict, all errors). */
export function createAjv(): Ajv2020 {
  return new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export function formatErrors(errors: ErrorObject[] | null | undefined): string[] {
  return (errors ?? []).map((e) => `${e.instancePath || "/"} ${e.message ?? "is invalid"}`);
}

/** Compile-once validator cache keyed by schema identity. */
export class SchemaValidator {
  private readonly ajv = createAjv();
  private readonly cache = new WeakMap<object, ValidateFunction>();

  validate(schema: JsonSchema, value: unknown): ValidationResult {
    if (typeof schema === "boolean") {
      return schema ? { valid: true, errors: [] } : { valid: false, errors: ["/ schema is false"] };
    }
    let fn = this.cache.get(schema);
    if (!fn) {
      fn = this.ajv.compile(schema);
      this.cache.set(schema, fn);
    }
    const valid = fn(value) as boolean;
    return { valid, errors: valid ? [] : formatErrors(fn.errors) };
  }
}
