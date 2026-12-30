#!/usr/bin/env node
import {
  constants,
  closeSync,
  fchmodSync,
  lstatSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TextDecoder } from "node:util";
import {
  buildEntities,
  detectHeuristic,
  detectRules,
  findLeaks,
  redact,
} from "./shield.ts";

const MAX_INPUT_BYTES = 10 * 1024 * 1024;
const MAX_TERMS_BYTES = 1024 * 1024;

export interface RedactionResult {
  redacted: string;
  entityCount: number;
}

export function processText(text: string, customTerms: string[] = []): RedactionResult {
  const raws = [
    ...detectRules(text),
    ...detectHeuristic(text),
    ...customTerms.map((term) => ({ text: term, type: "ORG" as const, source: "user" as const })),
  ];
  const entities = buildEntities(raws);
  for (const entity of entities) {
    if (entity.source === "user") entity.redact = true;
  }
  const redacted = redact(text, entities);
  const leaks = findLeaks(redacted, entities);
  if (leaks.length > 0) {
    throw new Error("Leak guard blocked output.");
  }
  return { redacted, entityCount: entities.length };
}

interface ParsedArgs {
  input?: string;
  reviewOutput?: string;
  approved?: string;
  output?: string;
  terms?: string;
  stdout: boolean;
}

class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliError";
  }
}

function parseArgs(args: string[]): ParsedArgs {
  const result: ParsedArgs = { stdout: false };
  const seen = new Set<string>();
  let positionalSeen = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) {
      if (positionalSeen || result.input || result.approved) throw new CliError("Invalid arguments.");
      result.input = arg;
      positionalSeen = true;
      continue;
    }

    if (seen.has(arg)) throw new CliError("Invalid arguments.");
    seen.add(arg);

    if (arg === "--stdout") {
      result.stdout = true;
      continue;
    }
    if (!["--review-output", "--approved", "--output", "--terms"].includes(arg)) {
      throw new CliError("Invalid arguments.");
    }
    const value = args[++i];
    if (!value || value.startsWith("--")) throw new CliError("Invalid arguments.");
    if (arg === "--review-output") result.reviewOutput = value;
    else if (arg === "--approved") result.approved = value;
    else if (arg === "--output") result.output = value;
    else result.terms = value;
  }

  const hasInput = Boolean(result.input);
  const hasReview = Boolean(result.reviewOutput);
  const hasApproved = Boolean(result.approved);
  const hasOutput = Boolean(result.output);
  const hasTerms = Boolean(result.terms);

  if (hasInput && hasReview && !hasApproved && !hasOutput && !result.stdout) {
    return result;
  }
  if (hasApproved && !hasInput && !hasReview && !hasTerms && (hasOutput !== result.stdout)) {
    return result;
  }
  throw new CliError("Invalid arguments.");
}

function assertTextFile(path: string): void {
  if (extname(path).toLowerCase() !== ".txt") throw new CliError("Unsupported file format.");
}

function readUtf8File(path: string, maxBytes: number): string {
  assertTextFile(path);
  let bytes: Buffer;
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > maxBytes) {
      throw new CliError("Input file is not supported.");
    }
    bytes = readFileSync(path);
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError("Unable to read input file.");
  }

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new CliError("Input is not valid UTF-8.");
  }
}

function readTerms(path: string): string[] {
  const text = readUtf8File(path, MAX_TERMS_BYTES);
  return text.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line.length > 0 && !line.startsWith("#"));
}

function assertSafeDestination(path: string): void {
  try {
    lstatSync(path);
    throw new CliError("Output already exists.");
  } catch (error) {
    if (error instanceof CliError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw new CliError("Unable to use output path.");
  }
}

function writeExclusive(path: string, content: string): void {
  assertTextFile(path);
  assertSafeDestination(path);

  let fd: number | undefined;
  try {
    fd = openSync(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    fchmodSync(fd, 0o600);
    writeFileSync(fd, content, "utf8");
  } catch {
    throw new CliError("Unable to create output file.");
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

function processReview(inputPath: string, reviewPath: string, termsPath?: string): void {
  const text = readUtf8File(inputPath, MAX_INPUT_BYTES);
  const terms = termsPath ? readTerms(termsPath) : [];
  const result = processText(text, terms);
  writeExclusive(reviewPath, result.redacted);
  console.log("Redacted review file written with 0600 permissions. Inspect it locally before sharing.");
}

function processApproved(approvedPath: string, outputPath?: string): void {
  const approved = readUtf8File(approvedPath, MAX_INPUT_BYTES);
  if (outputPath) {
    writeExclusive(outputPath, approved);
    console.log("Approved redacted file copied. No new redaction was performed.");
  } else {
    process.stdout.write(approved);
  }
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if (args.approved) {
    processApproved(args.approved, args.output);
    return;
  }
  if (args.input && args.reviewOutput) {
    processReview(args.input, args.reviewOutput, args.terms);
    return;
  }
  throw new CliError("Invalid arguments.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    const message = error instanceof CliError ? error.message : "Operation failed.";
    console.error(`Error: ${message}`);
    process.exitCode = 1;
  }
}
