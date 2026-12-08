#!/usr/bin/env node
// Checks a GoReleaser-generated Homebrew formula before it reaches the tap's main:
// every `url` is an https download from one RevKeen/cli release, and every
// `sha256` equals the digest that release published in checksums.txt.
//
// Usage: node .github/scripts/verify-formula.mjs <path to revkeen.rb>
//        <changed paths, one per line> | node .github/scripts/verify-formula.mjs --changed-files
//
// formula-check.yml runs this file from the tap's BASE branch and hands it the
// pull request's formula as text. It must never import, require or execute
// anything from the path it is given.
// Source: RevKeen/revkeen docs/templates/github/homebrew-tap/ (tested there).

import { lstatSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const RELEASE_URL = /^https:\/\/github\.com\/revkeen\/cli\/releases\/download\/(v[0-9]+\.[0-9]+\.[0-9]+)\/(revkeen_[a-z0-9]+_[a-z0-9]+\.tar\.gz)$/i;

const HOMEPAGE = /^\s*homepage "https:\/\/revkeen\.com"\s*$/;

// Returns { version, archives: [{ name, sha256 }] } or throws with every problem found.
export function parseFormula(text) {
  const problems = [];
  const version = /^\s*version "([^"]+)"\s*$/m.exec(text)?.[1];
  if (!version) problems.push('no version "…" line');

  const archives = [];
  const lines = text.split("\n");
  const digestLines = new Set();
  for (let i = 0; i < lines.length; i += 1) {
    const url = /^\s*url "([^"]*)"\s*$/.exec(lines[i])?.[1];
    if (url === undefined) continue;
    const match = RELEASE_URL.exec(url);
    if (!match) {
      problems.push(`url is not an https RevKeen/cli release archive: ${url}`);
      continue;
    }
    if (match[1] !== `v${version}`) {
      problems.push(`url is for ${match[1]}, the formula version is ${version}: ${url}`);
    }
    const sha256 = /^\s*sha256 "([^"]*)"\s*$/.exec(lines[i + 1] ?? "")?.[1];
    if (!/^[0-9a-f]{64}$/.test(sha256 ?? "")) {
      problems.push(`no lowercase sha256 on the line after ${url}`);
      continue;
    }
    digestLines.add(i + 1);
    archives.push({ name: match[2], sha256 });
  }
  // Every download must be one this check read. A url, digest or address in any
  // other form (url(...), single quotes, mirror, resource) is refused, not skipped.
  lines.forEach((line, i) => {
    if (digestLines.has(i) || /^\s*url "[^"]*"\s*$/.test(line) || HOMEPAGE.test(line)) return;
    if (/\b(url|sha256|mirror|resource)\b|:\/\//.test(line)) {
      problems.push(`line ${i + 1} is a download or address this check does not verify: ${line.trim()}`);
    }
  });
  if (archives.length === 0) problems.push("no release archive url found");
  if (/\bhttp:\/\//.test(text)) problems.push("the formula contains an http:// URL");
  if (problems.length > 0) throw new Error(problems.join("\n"));
  return { version, archives };
}

export function parseChecksums(text) {
  return new Map(
    text
      .split("\n")
      .map((line) => line.trim().split(/\s+/))
      .filter((parts) => parts.length === 2)
      .map(([digest, name]) => [name, digest]),
  );
}

// Throws unless every archive digest in the formula is the published one.
export function assertDigestsMatch(formula, checksums) {
  const problems = [];
  for (const { name, sha256 } of formula.archives) {
    const published = checksums.get(name);
    if (!published) problems.push(`${name} is not in the v${formula.version} checksums.txt`);
    else if (published !== sha256) problems.push(`${name}: formula has ${sha256}, the release published ${published}`);
  }
  if (problems.length > 0) throw new Error(problems.join("\n"));
}

export const FORMULA_PATH = "Formula/revkeen.rb";

// Throws when a pull request changes the formula together with anything else,
// so a release pull request cannot also change the check that judges it.
export function assertFormulaChangeIsAlone(paths) {
  const changed = paths.map((path) => path.trim()).filter(Boolean);
  if (changed.length === 0) throw new Error("the pull request lists no changed files");
  const others = changed.filter((path) => path !== FORMULA_PATH);
  if (others.length > 0 && others.length < changed.length) {
    throw new Error(`${FORMULA_PATH} must be the only file in a pull request that changes it; also changed:\n${others.join("\n")}`);
  }
}

async function main() {
  const path = process.argv[2];
  if (!path) throw new Error("usage: verify-formula.mjs <formula.rb> | --changed-files");
  if (path === "--changed-files") {
    assertFormulaChangeIsAlone(readFileSync(0, "utf8").split("\n"));
    console.log("ok: the formula is not changed together with other files");
    return;
  }
  if (!lstatSync(path).isFile()) throw new Error(`${path} is not a regular file`);
  const formula = parseFormula(readFileSync(path, "utf8"));
  const url = `https://github.com/revkeen/cli/releases/download/v${formula.version}/checksums.txt`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} returned ${response.status}`);
  if (!response.url.startsWith("https://")) throw new Error(`redirected off https: ${response.url}`);
  assertDigestsMatch(formula, parseChecksums(await response.text()));
  console.log(`ok: ${formula.archives.length} archives match the v${formula.version} checksums.txt`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(`::error::${error.message.replaceAll("\n", "%0A")}`);
    process.exit(1);
  });
}
