# Contributing

Thanks for helping. This project is a specification and a test suite, so changes need to be
precise and well justified.

## Set-up

```sh
npm ci
npm run lint && npm run typecheck && npm test && npm run build
```

Node 20 or 22. Tests run offline; they start local HTTP servers on `127.0.0.1` only.

## Kinds of change

**Bug fixes and runner features:** open a PR with a test. Keep runtime dependencies minimal
(today: `ajv`, `yaml`).

**New or changed test cases:** follow [docs/writing-cases.md](docs/writing-cases.md). Each case
must fail against a plausible broken harness; show that with `--adapter naive` or a small
fixture. Add the case id to the requirement's **Tests:** line in the spec. If the naive harness's
results change, update `test/conformance-naive.test.ts` and say why in the PR.

**Requirement changes (normative):** open an issue first using the feature template. A PR that
adds or changes a requirement must update, together:

1. `spec/v0.1/spec.md` (or the next version) with the id, keyword, level and text;
2. `src/spec/requirements.ts`;
3. at least one case in `cases/`;
4. the reference harness, if it no longer passes;
5. `CHANGELOG.md`.

Requirement ids are never reused. Cite the external text you rely on (MCP, OTel, OWASP, ...)
in `docs/standards.md`, and say "maps to"/"aligned with", never "compliant"/"certified".

**Adapters for third-party harnesses** belong in separate packages; link them from the README.

## Style

- TypeScript strict, ESM, `biome` formatting (`npm run lint:fix`).
- Conventional Commits (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).
- Small PRs. One behaviour per case.

## Good first issues

See [docs/good-first-issues.md](docs/good-first-issues.md).

By contributing you agree that your contributions are licensed under Apache-2.0.
