#! /usr/bin/env node
import { runCli } from "./cliMain";

void runCli(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
