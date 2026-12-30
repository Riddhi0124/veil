# Veil standalone redaction skill

Veil is a local, deterministic redaction tool packaged for use as an Agensi agent skill. It is derived from the Veil web application's `src/shield.ts` and relevant `src/types.ts`, with standalone Node.js entry points.

Version 1 supports UTF-8 plain-text (`.txt`) files only.

## Install

Requires Node.js 22.6 or newer. No package installation or network access is required:

```bash
cd agensi-skill
npm test
```

## Create and review redacted text

Create a redacted review document:

```bash
node scripts/redact.ts path/to/document.txt --review-output path/to/review-redacted.txt
```

Open `path/to/review-redacted.txt` locally, inspect it, and make any necessary corrections. The review file is created with `0600` permissions. The tool cannot prove complete anonymization.

After explicit human review, provide the reviewed file to the agent. The script does not regenerate or approve the document:

```bash
node scripts/redact.ts --approved path/to/human-reviewed.txt --stdout
```

Or copy the approved file to a new local output:

```bash
node scripts/redact.ts --approved path/to/human-reviewed.txt --output path/to/agent-input.txt
```

The agent-facing workflow is also defined in [SKILL.md](SKILL.md).

### Custom sensitive terms

Optional local terms can be supplied through a UTF-8 `.txt` file, with one term per line:

```text
Acme Fictional Works
Project Nightjar
CONFIDENTIAL-4821
```

```bash
node scripts/redact.ts path/to/document.txt --review-output path/to/review.txt --terms path/to/private-terms.txt
```

The custom terms file is local-only and must never be exposed to the agent. Blank lines and lines beginning with `#` are ignored.

## Privacy boundaries

- Detection and redaction run locally.
- The tool uses Node.js built-in modules and does not make network requests.
- It does not use Firebase, external APIs, cloud document parsing, or remote models.
- The CLI never prints the original document, detected sensitive entity values, or restoration mappings.
- If the leak guard detects a protected value in the proposed output, the command aborts without returning document content.
- The redaction result is not complete anonymization. The leak guard only checks previously identified entities.
- The local script creates review/output files exclusively with `0600` permissions and rejects existing destinations and symlink destinations.
- The script cannot independently authenticate human approval. Host-agent permissions and workflow enforcement are outside the script's control.

## Detection

The engine combines:

- Structured rules for email addresses, URLs, SSNs, Luhn-valid card numbers, phone numbers, labeled DOBs, labeled IDs, and common addresses.
- Title- and label-anchored name heuristics.
- Stable placeholder tokens and deduplicated entity matching.
- A local leak guard before output.

## Limitations

- Plain-text files only; PDF, DOCX, images, OCR, HTML, binary, and cloud documents are unsupported.
- Detection is pattern-based and best-effort.
- Unlabelled names, unusual formats, misspellings, abbreviations, context-dependent identifiers, and obfuscated values may be missed.
- The leak guard protects only entities detected and marked for redaction; it cannot find unrecognized sensitive values.
- Local human review is mandatory before text is passed to an AI agent.
- The local script limits input and custom-terms files to 10 MiB and 1 MiB respectively and rejects malformed UTF-8.
- The tool does not provide legal, medical, or privacy guarantees.

## Tests

```bash
npm test
```

Tests use fictional data and cover names, emails, phones, addresses, SSNs, card numbers, DOBs, account IDs, repeated identifiers, leak failures, and known detection limitations.

## License

Apache-2.0. See [LICENSE](LICENSE).
