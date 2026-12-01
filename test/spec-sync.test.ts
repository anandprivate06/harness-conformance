import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadCases } from "../src/cases/load.js";
import { REQUIREMENTS, SPEC_VERSION } from "../src/spec/requirements.js";
import { VERSION } from "../src/version.js";
import { ROOT } from "./helpers.js";

const spec = readFileSync(resolve(ROOT, "spec/v0.1/spec.md"), "utf8");
const HEADING = /^#### ([A-Z]{2,3}-\d{2}) \((MUST|SHOULD), (Core|Standard|Hardened)\): (.+)$/gm;

interface SpecReq {
  id: string;
  keyword: string;
  level: string;
  title: string;
  tests: string[];
}

function parseSpec(): SpecReq[] {
  const heads = [...spec.matchAll(HEADING)];
  return heads.map((m, i) => {
    const start = (m.index ?? 0) + m[0].length;
    const end = heads[i + 1]?.index ?? spec.length;
    const body = spec.slice(start, end);
    const testsLine = /\*\*Tests:\*\* ([^.]+)\./.exec(body);
    return {
      id: m[1] as string,
      keyword: m[2] as string,
      level: (m[3] as string).toLowerCase(),
      title: m[4] as string,
      tests: (testsLine?.[1] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    };
  });
}

describe("spec <-> requirement index", () => {
  const parsed = parseSpec();

  it("has the same requirement ids in the same order", () => {
    expect(parsed.map((r) => r.id)).toEqual(REQUIREMENTS.map((r) => r.id));
  });

  it("agrees on keyword, level and title", () => {
    for (const req of REQUIREMENTS) {
      const s = parsed.find((p) => p.id === req.id);
      expect(s, req.id).toBeDefined();
      expect(s?.keyword, req.id).toBe(req.keyword);
      expect(s?.level, req.id).toBe(req.level);
      expect(s?.title, req.id).toBe(req.title);
    }
  });

  it("lists exactly the shipped cases under each requirement", () => {
    const cases = loadCases();
    for (const s of parsed) {
      const ids = cases.filter((c) => c.requirement === s.id).map((c) => c.id);
      expect(s.tests, s.id).toEqual(ids);
    }
  });

  it("states the spec version", () => {
    expect(spec).toContain(`Version ${SPEC_VERSION}`);
  });

  it("package.json version matches src/version.ts", () => {
    const pkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8"));
    expect(pkg.version).toBe(VERSION);
  });

  it("never claims certification", () => {
    expect(spec).not.toMatch(/\bcertified\b/i);
    expect(spec).not.toMatch(/\bis compliant\b/i);
  });
});
