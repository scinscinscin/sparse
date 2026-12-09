import fs from "fs/promises";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli, USAGE } from "../src/cliMain";

const CLEAN_GRAMMAR = `<S>: <E>;
<E>: <T> [PLUS] <E>;
<E>: <T>;
<T>: [NUM];
`;

// Structurally identical to CLEAN_GRAMMAR but with a different terminal, so it generates
// a valid table that differs from CLEAN_GRAMMAR's table in its contents.
const OTHER_GRAMMAR = `<S>: <E>;
<E>: <T> [STAR] <E>;
<E>: <T>;
<T>: [NUM];
`;

let dir: string;
let logSpy: ReturnType<typeof vi.spyOn>;
let errSpy: ReturnType<typeof vi.spyOn>;

const logged = () => logSpy.mock.calls.map((c) => c.join("")).join("\n");
const errored = () => errSpy.mock.calls.map((c) => c.join("")).join("\n");

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "sparse-cli-"));
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  logSpy.mockRestore();
  errSpy.mockRestore();
  await fs.rm(dir, { recursive: true, force: true });
});

const writeGrammar = async (contents: string = CLEAN_GRAMMAR) => {
  const file = path.join(dir, "grammar.txt");
  await fs.writeFile(file, contents, "utf8");
  return file;
};

describe("runCli", () => {
  it("prints usage and exits 0 for --help", async () => {
    const code = await runCli(["--help"]);
    expect(code).toBe(0);
    expect(logged()).toContain("Usage:");
  });

  it("exits 1 when --input is missing", async () => {
    const code = await runCli([]);
    expect(code).toBe(1);
    expect(errored()).toContain("--input");
  });

  it("exits 1 when the grammar file does not exist", async () => {
    const code = await runCli(["--input", path.join(dir, "nope.txt"), "--output", path.join(dir, "t.txt")]);
    expect(code).toBe(1);
  });

  it("exits 1 on a malformed grammar", async () => {
    const file = await writeGrammar(`<S>: ;
`);
    const code = await runCli(["--input", file, "--output", path.join(dir, "t.txt")]);
    expect(code).toBe(1);
  });

  it("exits 0 and writes the table for a clean grammar", async () => {
    const file = await writeGrammar();
    const output = path.join(dir, "out", "table.txt");
    const code = await runCli(["--input", file, "--output", output]);
    expect(code).toBe(0);
    const written = await fs.readFile(output, "utf8");
    expect(written.length).toBeGreaterThan(0);
  });

  it("prints the table to stdout with --stdout", async () => {
    const file = await writeGrammar();
    const code = await runCli(["--input", file, "--stdout"]);
    expect(code).toBe(0);
    expect(logged()).toMatch(/\[NUM\]=s\d+/);
  });

  it("exits 1 for an invalid --on-conflict value", async () => {
    const file = await writeGrammar();
    const code = await runCli(["--input", file, "--stdout", "--on-conflict", "bogus"]);
    expect(code).toBe(1);
    expect(errored()).toContain("--on-conflict");
  });

  it("--check exits 0 when the table matches the grammar", async () => {
    const file = await writeGrammar();
    const output = path.join(dir, "table.txt");
    expect(await runCli(["--input", file, "--output", output])).toBe(0);
    const code = await runCli(["--input", file, "--output", output, "--check"]);
    expect(code).toBe(0);
    expect(logged()).toContain("matches");
  });

  it("--check exits 1 when the table is out of date", async () => {
    const file = await writeGrammar();
    const output = path.join(dir, "table.txt");
    expect(await runCli(["--input", file, "--output", output])).toBe(0);
    // Check the same table against a different (but equally valid) grammar: the table
    // parses and validates, but its contents no longer match the regenerated one.
    const otherFile = path.join(dir, "other.txt");
    await fs.writeFile(otherFile, OTHER_GRAMMAR, "utf8");
    const code = await runCli(["--input", otherFile, "--output", output, "--check"]);
    expect(code).toBe(1);
    expect(errored()).toContain("out of date");
  });

  it("--check exits 1 with a parse error when the table file is malformed", async () => {
    const file = await writeGrammar();
    const output = path.join(dir, "table.txt");
    // A one-state table that shifts to a state that does not exist.
    await fs.writeFile(output, "[NUM]=s999\n", "utf8");
    const code = await runCli(["--input", file, "--output", output, "--check"]);
    expect(code).toBe(1);
    expect(logged()).toContain("s999");
  });

  it("--check and --stdout are mutually exclusive", async () => {
    const file = await writeGrammar();
    const code = await runCli(["--input", file, "--stdout", "--check"]);
    expect(code).toBe(1);
  });
});
