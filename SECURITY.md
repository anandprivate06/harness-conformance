# Security policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.1.x   | yes       |

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private vulnerability reporting ("Report a
vulnerability" on the Security tab) for this repository. Contact address: hello@vexlari.tech. We aim to
acknowledge reports within 7 days.

## Scope

Relevant reports include:

- the runner or mock server doing something unsafe with case files or HTTP input (for example
  binding to a non-loopback interface, path traversal, unbounded resource use);
- reports leaking data a user would reasonably expect to stay local;
- a test case that passes a harness that clearly violates the requirement (a false pass is a
  security issue for a conformance suite).

## Design notes

- The mock server binds to `127.0.0.1` on a random port and limits request bodies to 8 MiB.
- No network calls beyond loopback; no telemetry; no real API keys are read.
- Case files are validated against a JSON Schema before use. Only `exec:` adapters, chosen
  explicitly on the command line, start processes.
- Passing this suite does not make an agent secure. See the limitations in the README.
