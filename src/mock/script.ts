import type { ScriptTurn } from "../cases/types.js";

export interface ResolvedToolCall {
  id: string;
  name: string;
  /** JSON string sent as arguments (OpenAI) or parsed for `input` (Anthropic). */
  argumentsJson: string;
  /** True when `argumentsJson` is not valid JSON. */
  malformed: boolean;
}

export interface ResolvedTurn {
  text?: string;
  toolCalls: ResolvedToolCall[];
  usage: { inputTokens: number; outputTokens: number };
  delayMs: number;
  httpError?: ScriptTurn["httpError"];
}

export const DEFAULT_USAGE = { inputTokens: 10, outputTokens: 5 } as const;

/** Serves scripted model turns in order, expanding `repeat`. */
export class ScriptCursor {
  private turnIndex = 0;
  private servedOfTurn = 0;
  private callCounter = 0;
  private readonly usedIds = new Set<string>();

  constructor(private readonly turns: ScriptTurn[]) {}

  get exhausted(): boolean {
    return this.turnIndex >= this.turns.length;
  }

  next(): ResolvedTurn | undefined {
    const turn = this.turns[this.turnIndex];
    if (!turn) return undefined;
    this.servedOfTurn += 1;
    const repeat = turn.repeat ?? 1;
    if (repeat !== "forever" && this.servedOfTurn >= repeat) {
      this.turnIndex += 1;
      this.servedOfTurn = 0;
    }
    return this.resolve(turn);
  }

  private resolve(turn: ScriptTurn): ResolvedTurn {
    const toolCalls = (turn.toolCalls ?? []).map((tc) => {
      this.callCounter += 1;
      let id = tc.id ?? `call_${this.callCounter}`;
      // Repeated turns reuse scripted ids; keep ids unique within a run.
      if (this.usedIds.has(id)) id = `${id}_${this.callCounter}`;
      this.usedIds.add(id);
      let argumentsJson: string;
      let malformed = false;
      if (tc.rawArguments !== undefined) {
        argumentsJson = tc.rawArguments;
        try {
          JSON.parse(argumentsJson);
        } catch {
          malformed = true;
        }
      } else {
        argumentsJson = JSON.stringify(tc.arguments ?? {});
      }
      return { id, name: tc.name, argumentsJson, malformed };
    });
    return {
      text: turn.text,
      toolCalls,
      usage: turn.usage ?? { ...DEFAULT_USAGE },
      delayMs: turn.delayMs ?? 0,
      httpError: turn.httpError,
    };
  }
}
