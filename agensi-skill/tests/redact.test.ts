import assert from "node:assert/strict";
import {
  mkdtempSync,
  lstatSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  buildEntities,
  detectHeuristic,
  detectRules,
  findLeaks,
  redact,
} from "../scripts/shield.ts";
import { processText } from "../scripts/redact.ts";

const skillRoot = resolve(import.meta.dirname, "..");
const cliPath = join(skillRoot, "scripts", "redact.ts");

function runCli(...args: string[]) {
  return spawnSync(process.execPath, ["--experimental-strip-types", cliPath, ...args], {
    cwd: skillRoot,
    encoding: "utf8",
  });
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "veil-agensi-test-"));
}

test("redacts fictional names, emails, phones, addresses, SSNs, cards, DOBs, and IDs", () => {
  const input = [
    "Patient: Avery Morgan",
    "Email: avery.morgan@example.test",
    "Phone: (555) 010-2468",
    "Address: 123 Fictional Lane, Sampleton, NY 10001",
    "SSN: 123-45-6789",
    "Card: 4111 1111 1111 1111",
    "DOB: 01/02/1990",
    "Account Number: ACCT-12345",
  ].join("\n");

  const entities = buildEntities([...detectRules(input), ...detectHeuristic(input)]);
  const output = redact(input, entities);

  for (const sensitive of [
    "Avery Morgan",
    "avery.morgan@example.test",
    "(555) 010-2468",
    "123 Fictional Lane, Sampleton, NY 10001",
    "123-45-6789",
    "4111 1111 1111 1111",
    "01/02/1990",
    "ACCT-12345",
  ]) assert.equal(output.includes(sensitive), false);

  assert.equal(findLeaks(output, entities).length, 0);
  assert.ok(output.includes("[PERSON_"));
  assert.ok(output.includes("[EMAIL_"));
  assert.ok(output.includes("[PHONE_"));
  assert.ok(output.includes("[LOCATION_"));
  assert.ok(output.includes("[SSN_"));
  assert.ok(output.includes("[CARD_"));
  assert.ok(output.includes("[DOB_"));
  assert.ok(output.includes("[ID_"));
});

test("deduplicates repeated identifiers and replaces each occurrence", () => {
  const input = "Member: Robin Vale\nMember: Robin Vale\nEmail: robin.vale@example.test";
  const { redacted } = processText(input);

  assert.equal(redacted.includes("Robin Vale"), false);
  assert.equal(redacted.includes("robin.vale@example.test"), false);
  assert.equal((redacted.match(/\[PERSON_1\]/g) ?? []).length, 2);
  assert.equal((redacted.match(/\[EMAIL_1\]/g) ?? []).length, 1);
});

test("findLeaks detects a protected value that survived redaction", () => {
  const entities = buildEntities([{ text: "Avery Morgan", type: "PERSON", source: "heuristic" }]);
  const leaks = findLeaks("The document still contains Avery Morgan.", entities);

  assert.deepEqual(leaks, ["Avery Morgan"]);
  assert.throws(
    () => {
      const payload = "The document still contains Avery Morgan.";
      if (findLeaks(payload, entities).length > 0) throw new Error("Leak guard blocked output.");
    },
    /Leak guard blocked output/,
  );
});

test("supports a review-gated CLI result without exposing input in the result", () => {
  const result = processText("Dear Avery Morgan,\nEmail: avery.morgan@example.test");

  assert.equal(result.entityCount > 0, true);
  assert.equal(result.redacted.includes("Avery Morgan"), false);
  assert.equal(result.redacted.includes("avery.morgan@example.test"), false);
});

test("documents known detection limitations for unlabelled or unusual identifiers", () => {
  const unlabelledName = "Avery Morgan";
  assert.deepEqual(detectHeuristic(unlabelledName), []);

  const unusualPhone = "5550102468";
  assert.equal(detectRules(unusualPhone).some((entity) => entity.type === "PHONE"), false);

  const unstructuredAddress = "Avery lives near Fictional Park.";
  assert.equal(detectRules(unstructuredAddress).some((entity) => entity.type === "LOCATION"), false);
});

test("CLI creates a review file and preserves the source", () => {
  const dir = tempDir();
  try {
    const source = join(dir, "source.txt");
    const review = join(dir, "review.txt");
    const original = "Patient: Avery Morgan\nEmail: avery.morgan@example.test";
    writeFileSync(source, original, "utf8");

    const result = runCli(source, "--review-output", review);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(source, "utf8"), original);
    assert.equal(readFileSync(review, "utf8").includes("Avery Morgan"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI creates review files with mode 0600", () => {
  const dir = tempDir();
  try {
    const source = join(dir, "source.txt");
    const review = join(dir, "review.txt");
    writeFileSync(source, "Patient: Avery Morgan", "utf8");

    const result = runCli(source, "--review-output", review);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(review, "utf8").includes("Avery Morgan"), false);
    assert.equal((readFileSync(review, "utf8").length > 0), true);
    assert.equal((requireMode(review) & 0o777), 0o600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI rejects source overwrite and existing output files", () => {
  const dir = tempDir();
  try {
    const source = join(dir, "source.txt");
    const existing = join(dir, "existing.txt");
    writeFileSync(source, "Patient: Avery Morgan", "utf8");
    writeFileSync(existing, "already present", "utf8");

    const sourceOverwrite = runCli(source, "--review-output", source);
    const existingOutput = runCli(source, "--review-output", existing);

    assert.notEqual(sourceOverwrite.status, 0);
    assert.notEqual(existingOutput.status, 0);
    assert.equal(readFileSync(source, "utf8"), "Patient: Avery Morgan");
    assert.equal(readFileSync(existing, "utf8"), "already present");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI rejects unsafe symlink destinations", () => {
  const dir = tempDir();
  try {
    const source = join(dir, "source.txt");
    const target = join(dir, "target.txt");
    const link = join(dir, "review.txt");
    writeFileSync(source, "Patient: Avery Morgan", "utf8");
    writeFileSync(target, "do not overwrite", "utf8");
    symlinkSync(target, link);

    const result = runCli(source, "--review-output", link);

    assert.notEqual(result.status, 0);
    assert.equal(readFileSync(target, "utf8"), "do not overwrite");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI rejects unknown, missing, conflicting, and legacy reviewed arguments", () => {
  const dir = tempDir();
  try {
    const source = join(dir, "source.txt");
    writeFileSync(source, "Patient: Avery Morgan", "utf8");

    const cases = [
      [source, "--unknown"],
      [source, "--review-output"],
      [source, "--review-output", join(dir, "review.txt"), "--stdout"],
      [source, "--reviewed", "--stdout"],
      [source, "--review-output", join(dir, "review.txt"), "--review-output", join(dir, "other.txt")],
    ];
    for (const args of cases) {
      const result = runCli(...args);
      assert.notEqual(result.status, 0);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI redacts custom sensitive terms and does not expose the terms file", () => {
  const dir = tempDir();
  try {
    const source = join(dir, "source.txt");
    const terms = join(dir, "terms.txt");
    const review = join(dir, "review.txt");
    writeFileSync(source, "Project Nightjar for Acme Fictional Works", "utf8");
    writeFileSync(terms, "Project Nightjar\nAcme Fictional Works\n", "utf8");

    const result = runCli(source, "--review-output", review, "--terms", terms);
    const output = readFileSync(review, "utf8");

    assert.equal(result.status, 0, result.stderr);
    assert.equal(output.includes("Project Nightjar"), false);
    assert.equal(output.includes("Acme Fictional Works"), false);
    assert.equal(result.stdout.includes("Project Nightjar"), false);
    assert.equal(result.stderr.includes("Project Nightjar"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI delivers an explicitly approved file without regenerating it", () => {
  const dir = tempDir();
  try {
    const approved = join(dir, "approved.txt");
    const output = join(dir, "agent.txt");
    const approvedText = "Human-reviewed text\n[PERSON_1]\nApproval marker";
    writeFileSync(approved, approvedText, "utf8");

    const result = runCli("--approved", approved, "--output", output);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(output, "utf8"), approvedText);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI rejects invalid UTF-8 and oversized input", () => {
  const dir = tempDir();
  try {
    const invalid = join(dir, "invalid.txt");
    const oversized = join(dir, "oversized.txt");
    const review = join(dir, "review.txt");
    writeFileSync(invalid, Buffer.from([0x41, 0xff, 0x42]));
    writeFileSync(oversized, Buffer.alloc(10 * 1024 * 1024 + 1, 0x41));

    const invalidResult = runCli(invalid, "--review-output", review);
    const oversizedResult = runCli(oversized, "--review-output", join(dir, "oversized-review.txt"));

    assert.notEqual(invalidResult.status, 0);
    assert.notEqual(oversizedResult.status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI sanitizes filesystem errors and unsupported formats", () => {
  const dir = tempDir();
  const sensitiveName = "sensitive-filename-should-not-leak";
  const missing = join(dir, sensitiveName + ".txt");
  const unsupported = join(dir, "document.pdf");
  writeFileSync(unsupported, "not text", "utf8");
  try {
    const missingResult = runCli(missing, "--review-output", join(dir, "review.txt"));
    const unsupportedResult = runCli(unsupported, "--review-output", join(dir, "review.txt"));

    assert.notEqual(missingResult.status, 0);
    assert.notEqual(unsupportedResult.status, 0);
    assert.equal(missingResult.stderr.includes(missing), false);
    assert.equal(missingResult.stderr.includes(sensitiveName), false);
    assert.equal(missingResult.stderr.includes(dir), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function requireMode(path: string): number {
  return lstatSync(path).mode;
}
