import { randomBytes } from "node:crypto";
import type { SpanData } from "../../types.js";

/** OTLP span kinds. */
export const SpanKind = { INTERNAL: 1, CLIENT: 3 } as const;
/** OTLP status codes. */
export const StatusCode = { UNSET: 0, OK: 1, ERROR: 2 } as const;

const nowNanos = () => (BigInt(Date.now()) * 1_000_000n).toString();

export class Span {
  readonly data: SpanData;
  private ended = false;

  constructor(
    private readonly tracer: Tracer,
    name: string,
    kind: number,
    attributes: Record<string, unknown>,
    parent?: Span,
  ) {
    this.data = {
      traceId: parent?.data.traceId ?? randomBytes(16).toString("hex"),
      spanId: randomBytes(8).toString("hex"),
      name,
      kind,
      startTimeUnixNano: nowNanos(),
      attributes: { ...attributes },
    };
    if (parent) this.data.parentSpanId = parent.data.spanId;
  }

  set(key: string, value: unknown): this {
    if (value !== undefined) this.data.attributes[key] = value;
    return this;
  }

  /** Record an error per the OTel "Recording errors" guidance: error.type + ERROR status. */
  fail(errorType: string, message?: string): this {
    this.data.attributes["error.type"] = errorType || "_OTHER";
    this.data.status = { code: StatusCode.ERROR, message };
    return this;
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.data.endTimeUnixNano = nowNanos();
    this.tracer.finished.push(this.data);
  }
}

/**
 * A deliberately tiny tracer that produces OTLP-shaped spans. A production harness would use
 * the OpenTelemetry SDK; this keeps the package free of runtime dependencies.
 */
export class Tracer {
  readonly finished: SpanData[] = [];

  start(name: string, kind: number, attributes: Record<string, unknown>, parent?: Span): Span {
    return new Span(this, name, kind, attributes, parent);
  }

  /** Take finished spans (clears the buffer). */
  drain(): SpanData[] {
    return this.finished.splice(0, this.finished.length);
  }
}
