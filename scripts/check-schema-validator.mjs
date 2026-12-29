import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createSchemaValidatorSource,
  createV4SchemaValidatorSource,
  generatedValidatorUrl,
  generatedV4ValidatorUrl,
} from "./schema-validator-source.mjs";

export function validatorSourcesMatch(actual, expected) {
  return actual.replaceAll("\r\n", "\n") === expected.replaceAll("\r\n", "\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [expected, actual, expectedV4, actualV4] = await Promise.all([
    createSchemaValidatorSource(),
    readFile(generatedValidatorUrl, "utf8"),
    createV4SchemaValidatorSource(),
    readFile(generatedV4ValidatorUrl, "utf8"),
  ]);

  if (!validatorSourcesMatch(actual, expected) || !validatorSourcesMatch(actualV4, expectedV4)) {
    console.error("Generated schema validator is stale. Run: npm run generate:schema-validator");
    process.exitCode = 1;
  }
}
