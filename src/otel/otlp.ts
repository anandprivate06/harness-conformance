import type { SpanData } from "../types.js";

/**
 * Minimal OTLP/JSON (ExportTraceServiceRequest) encoding and decoding.
 * Reference: https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding
 */

export interface OtlpAnyValue {
  stringValue?: string;
  boolValue?: boolean;
  intValue?: string | number;
  doubleValue?: number;
  arrayValue?: { values?: OtlpAnyValue[] };
  kvlistValue?: { values?: OtlpKeyValue[] };
  bytesValue?: string;
}

export interface OtlpKeyValue {
  key: string;
  value?: OtlpAnyValue;
}

export interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind?: number;
  startTimeUnixNano?: string;
  endTimeUnixNano?: string;
  attributes?: OtlpKeyValue[];
  status?: { code?: number; message?: string };
}

export interface ExportTraceServiceRequest {
  resourceSpans: Array<{
    resource?: { attributes?: OtlpKeyValue[] };
    scopeSpans?: Array<{ scope?: { name?: string; version?: string }; spans?: OtlpSpan[] }>;
  }>;
}

export function encodeValue(v: unknown): OtlpAnyValue {
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { boolValue: v };
  if (typeof v === "number")
    return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v };
  if (typeof v === "bigint") return { intValue: v.toString() };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeValue) } };
  if (v && typeof v === "object") {
    return {
      kvlistValue: {
        values: Object.entries(v).map(([key, value]) => ({ key, value: encodeValue(value) })),
      },
    };
  }
  return { stringValue: String(v) };
}

export function decodeValue(v: OtlpAnyValue | undefined): unknown {
  if (!v || typeof v !== "object") return undefined;
  if ("stringValue" in v) return v.stringValue;
  if ("boolValue" in v) return v.boolValue;
  if ("intValue" in v) return Number(v.intValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("arrayValue" in v) return (v.arrayValue?.values ?? []).map(decodeValue);
  if ("kvlistValue" in v) {
    return Object.fromEntries(
      (v.kvlistValue?.values ?? []).map((kv) => [kv.key, decodeValue(kv.value)]),
    );
  }
  if ("bytesValue" in v) return v.bytesValue;
  return undefined;
}

export function toOtlpJson(
  spans: SpanData[],
  resource: Record<string, unknown> = { "service.name": "agent-harness" },
  scopeName = "harness-conformance",
): ExportTraceServiceRequest {
  return {
    resourceSpans: [
      {
        resource: {
          attributes: Object.entries(resource).map(([key, value]) => ({
            key,
            value: encodeValue(value),
          })),
        },
        scopeSpans: [
          {
            scope: { name: scopeName },
            spans: spans.map((s) => {
              const out: OtlpSpan = {
                traceId: s.traceId,
                spanId: s.spanId,
                name: s.name,
                kind: s.kind ?? 1,
                startTimeUnixNano: s.startTimeUnixNano ?? "0",
                endTimeUnixNano: s.endTimeUnixNano ?? "0",
                attributes: Object.entries(s.attributes).map(([key, value]) => ({
                  key,
                  value: encodeValue(value),
                })),
              };
              if (s.parentSpanId) out.parentSpanId = s.parentSpanId;
              if (s.status) out.status = s.status;
              return out;
            }),
          },
        ],
      },
    ],
  };
}

export class OtlpDecodeError extends Error {}

/** Decode an OTLP/JSON trace export. Throws OtlpDecodeError on structurally invalid input. */
export function fromOtlpJson(body: unknown): SpanData[] {
  if (
    !body ||
    typeof body !== "object" ||
    !Array.isArray((body as { resourceSpans?: unknown }).resourceSpans)
  ) {
    throw new OtlpDecodeError("expected an object with a resourceSpans array");
  }
  const out: SpanData[] = [];
  for (const rs of (body as ExportTraceServiceRequest).resourceSpans) {
    for (const ss of rs?.scopeSpans ?? []) {
      for (const s of ss?.spans ?? []) {
        if (
          !s ||
          typeof s.traceId !== "string" ||
          typeof s.spanId !== "string" ||
          typeof s.name !== "string"
        ) {
          throw new OtlpDecodeError("span is missing traceId, spanId or name");
        }
        const span: SpanData = {
          traceId: s.traceId,
          spanId: s.spanId,
          name: s.name,
          kind: typeof s.kind === "number" ? s.kind : undefined,
          startTimeUnixNano: s.startTimeUnixNano,
          endTimeUnixNano: s.endTimeUnixNano,
          attributes: Object.fromEntries(
            (s.attributes ?? []).map((kv) => [kv.key, decodeValue(kv.value)]),
          ),
        };
        if (s.parentSpanId) span.parentSpanId = s.parentSpanId;
        if (s.status) span.status = { code: s.status.code ?? 0, message: s.status.message };
        out.push(span);
      }
    }
  }
  return out;
}
