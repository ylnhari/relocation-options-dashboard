import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { validatorSourcesMatch } from "../scripts/check-schema-validator.mjs";
import * as validatorSource from "../scripts/schema-validator-source.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

function readJson(relativeUrl) {
  return JSON.parse(readFileSync(new URL(relativeUrl, import.meta.url), "utf8"));
}

function readDeclaredVersion(pkg, name) {
  return pkg.dependencies?.[name] ?? pkg.devDependencies?.[name];
}

function stripYamlComment(value) {
  let quote = null;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === "#" && (i === 0 || /\s/.test(value[i - 1]))) {
      return value.slice(0, i).trim();
    }
  }
  return value.trim();
}

function unquote(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function extractRunsOnLabels(workflowText) {
  const lines = workflowText.split(/\r?\n/);
  const labels = [];

  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^(\s*)runs-on:\s*(.*)$/);
    if (!match) continue;
    const baseIndent = match[1].length;
    const rawValue = stripYamlComment(match[2]);

    if (rawValue.startsWith("[") && rawValue.endsWith("]")) {
      const items = rawValue
        .slice(1, -1)
        .split(",")
        .map((item) => unquote(item))
        .filter(Boolean);
      labels.push(...items);
    } else if (rawValue) {
      labels.push(unquote(rawValue));
    } else {
      for (let j = i + 1; j < lines.length; j += 1) {
        const nextLine = lines[j];
        if (!nextLine.trim() || nextLine.trim().startsWith("#")) continue;
        const indent = nextLine.match(/^(\s*)/)[1].length;
        if (indent <= baseIndent) break;
        const itemMatch = nextLine.match(/^\s*-\s*(.+)$/);
        if (itemMatch) {
          labels.push(unquote(stripYamlComment(itemMatch[1])));
        }
      }
    }
  }

  return labels;
}

function parseVersionTuple(text) {
  const match = text.match(/^v?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?(?:[-+].*)?$/i);
  if (!match) return null;
  const toPart = (part) => (!part || part === "x" || part === "X" || part === "*" ? null : Number(part));
  return [Number(match[1]), toPart(match[2]), toPart(match[3])];
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function formatVersion(version) {
  return version.join(".");
}

function parseComparatorLowerBound(token) {
  if (token === "*" || token === "x" || token === "X") return [0, 0, 0];
  if (/^(?:<=|<|!=)/.test(token)) return null;

  const match = token.match(/^(>=|>|\^|~|=)?(.+)$/);
  if (!match) {
    throw new Error(`Unsupported Node engine comparator: ${token}`);
  }
  const operator = match[1] ?? "";
  const rawVersion = match[2];
  if (rawVersion === "*" || rawVersion === "x" || rawVersion === "X") return [0, 0, 0];

  const parts = parseVersionTuple(rawVersion);
  if (!parts) {
    throw new Error(`Unsupported Node engine version: ${token}`);
  }

  const [major, minor, patch] = parts;
  if (operator === ">") {
    if (minor === null) return [major + 1, 0, 0];
    if (patch === null) return [major, minor + 1, 0];
    return [major, minor, patch + 1];
  }
  return [major, minor ?? 0, patch ?? 0];
}

function parseMinimumNodeVersion(range) {
  const trimmed = range.trim();
  if (!trimmed) return [0, 0, 0];

  const alternatives = trimmed.split("||").map((alt) => alt.trim()).filter(Boolean);
  let lowest = null;

  for (const alternative of alternatives) {
    const hyphenMatch = alternative.match(/^(.+?)\s+-\s+(.+)$/);
    const effective = hyphenMatch ? hyphenMatch[1].trim() : alternative;
    const normalized = effective.replace(/(>=|<=|>|<|!=|\^|~|=)\s+/g, "$1");
    const tokens = normalized.split(/\s+/).filter(Boolean);

    let altMinimum = [0, 0, 0];
    for (const token of tokens) {
      const bound = parseComparatorLowerBound(token);
      if (bound && compareVersions(bound, altMinimum) > 0) {
        altMinimum = bound;
      }
    }

    if (lowest === null || compareVersions(altMinimum, lowest) < 0) {
      lowest = altMinimum;
    }
  }

  if (lowest === null) {
    throw new Error(`Could not determine minimum Node version from range: ${range}`);
  }
  return lowest;
}

test("schema validator comparison treats CRLF and LF as equal and detects content changes", () => {
  const lf = "const a = 1;\nexport const b = 2;\n";
  const crlf = "const a = 1;\r\nexport const b = 2;\r\n";
  assert.equal(validatorSourcesMatch(crlf, lf), true);
  assert.equal(validatorSourcesMatch(lf, crlf), true);
  assert.equal(validatorSourcesMatch(lf, lf), true);
  assert.equal(validatorSourcesMatch("const a = 1;\rconst b = 2;\n", "const a = 1;\nconst b = 2;\n"), false);
  assert.equal(validatorSourcesMatch("const a = 1;\r\nexport const b = 3;\r\n", lf), false);
});

test("every generated validator has an eol=lf rule in .gitattributes", () => {
  const validatorUrls = Object.entries(validatorSource)
    .filter(
      ([name, value]) =>
        value instanceof URL && (/generated.*validator/i.test(name) || value.pathname.endsWith(".generated.mjs")),
    )
    .map(([, value]) => value);
  assert.ok(validatorUrls.length >= 2, "expected at least two generated validator URLs");

  const gitattributesLines = readFileSync(new URL("../.gitattributes", import.meta.url), "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));

  for (const url of validatorUrls) {
    const relativePath = path.relative(repoRoot, fileURLToPath(url)).replaceAll("\\", "/");
    const matchingRule = gitattributesLines.find((line) => {
      const [pattern, ...attributes] = line.split(/\s+/);
      return pattern === relativePath && attributes.includes("eol=lf");
    });
    assert.ok(matchingRule, `missing eol=lf rule in .gitattributes for ${relativePath}`);
  }
});

test("@tailwindcss/postcss and tailwindcss versions match in package.json", () => {
  const pkg = readJson("../package.json");
  const postcssVersion = readDeclaredVersion(pkg, "@tailwindcss/postcss");
  const tailwindVersion = readDeclaredVersion(pkg, "tailwindcss");
  assert.ok(postcssVersion, "missing @tailwindcss/postcss version in package.json");
  assert.ok(tailwindVersion, "missing tailwindcss version in package.json");
  assert.equal(postcssVersion, tailwindVersion);
});

test("CI workflow does not use -latest runs-on labels", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const labels = extractRunsOnLabels(workflow);
  assert.ok(labels.length > 0, "expected at least one runs-on label in .github/workflows/ci.yml");
  for (const label of labels) {
    assert.doesNotMatch(label, /-latest$/i, `CI runs-on label must not end with -latest: ${label}`);
  }
});

test("package.json engines.node satisfies installed direct dependencies and wrangler", () => {
  const pkg = readJson("../package.json");
  assert.ok(pkg.engines?.node, "missing engines.node in package.json");
  const repoMin = parseMinimumNodeVersion(pkg.engines.node);

  const packageNames = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
    "wrangler",
  ]);

  let checkedCount = 0;
  for (const name of [...packageNames].sort()) {
    const depPkgUrl = new URL(`../node_modules/${name}/package.json`, import.meta.url);
    if (!existsSync(depPkgUrl)) continue;
    checkedCount += 1;
    const depPkg = JSON.parse(readFileSync(depPkgUrl, "utf8"));
    const depEngine = depPkg.engines?.node;
    if (!depEngine) continue;
    const depMin = parseMinimumNodeVersion(depEngine);
    assert.ok(
      compareVersions(repoMin, depMin) >= 0,
      `package.json engines.node (${pkg.engines.node}, min ${formatVersion(repoMin)}) is lower than ${name} engines.node (${depEngine}, min ${formatVersion(depMin)})`,
    );
  }

  assert.ok(checkedCount > 0, "expected installed direct dependencies to be checked");
});
