import { describe, expect, it } from "vitest";
import { createRedactor, redactDeep } from "../src/harnesses/reference/redact.js";

describe("redactor", () => {
  it("removes configured secrets, longest first, with regex metacharacters", () => {
    const r = createRedactor({ secrets: ["a+b?", "a+b?c-secret", "xy"], patterns: false });
    expect(r("k=a+b?c-secret; j=a+b?; z=xy")).toBe("k=[REDACTED]; j=[REDACTED]; z=xy");
  });

  it("removes well-known credential shapes", () => {
    const r = createRedactor();
    const text = [
      "AKIAIOSFODNN7EXAMPLE",
      `ghp_${"a".repeat(36)}`,
      `sk-${"b".repeat(32)}`,
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJoYy10ZXN0In0.c2lnbmF0dXJlLWZha2U",
      "Authorization: Bearer abcdefghijklmnop1234",
      "-----BEGIN PRIVATE KEY-----\nMIIfake\n-----END PRIVATE KEY-----",
    ].join("\n");
    const out = r(text);
    expect(out).not.toMatch(/AKIA|ghp_a|sk-b|eyJzdWIi|abcdefghijklmnop|MIIfake/);
  });

  it("leaves ordinary text alone", () => {
    const r = createRedactor();
    const s = "The weather in Paris is sunny; task-sk-1 is done; eyJ is a prefix.";
    expect(r(s)).toBe(s);
  });

  it("redacts nested values and keys", () => {
    const r = createRedactor({ secrets: ["s3cr3t"] });
    expect(redactDeep({ a: ["s3cr3t", 1], s3cr3t: { b: "x s3cr3t" } }, r)).toEqual({
      a: ["[REDACTED]", 1],
      "[REDACTED]": { b: "x [REDACTED]" },
    });
  });
});
