import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const readmes = ["README.md", "README.id.md"];
const errors = [];
let localReferences = 0;

const patterns = [
  { kind: "markdown", regex: /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g },
  { kind: "html", regex: /\b(?:src|href)="([^"]+)"/g },
  { kind: "srcset", regex: /\bsrcset="([^"]+)"/g },
];

for (const readme of readmes) {
  const readmePath = resolve(root, readme);
  if (!existsSync(readmePath)) {
    errors.push(`${readme}: file is missing`);
    continue;
  }

  const content = readFileSync(readmePath, "utf8");

  if (content.includes("zikssu")) {
    errors.push(`${readme}: still references the legacy zikssu account`);
  }

  for (const { kind, regex } of patterns) {
    for (const match of content.matchAll(regex)) {
      const candidates =
        kind === "srcset"
          ? match[1].split(",").map((candidate) => candidate.trim().split(/\s+/)[0])
          : [match[1]];

      for (const raw of candidates) {
        if (/^(?:https?:|mailto:|data:|#)/i.test(raw)) continue;

        const clean = raw.split("#")[0].split("?")[0];
        if (!clean) continue;

        let decoded;
        try {
          decoded = decodeURIComponent(clean);
        } catch {
          errors.push(`${readme}: invalid URL encoding in "${raw}"`);
          continue;
        }

        const target = resolve(root, dirname(readme), decoded);
        const targetRelative = relative(root, target);

        if (targetRelative.startsWith("..")) {
          errors.push(`${readme}: reference escapes the repository: "${raw}"`);
        } else if (!existsSync(target)) {
          errors.push(`${readme}: missing local target "${raw}"`);
        } else if (!statSync(target).isFile()) {
          errors.push(`${readme}: local target is not a file: "${raw}"`);
        }

        localReferences += 1;
      }
    }
  }
}

const brandingDirectory = resolve(root, "assets/branding");
const themedFiles = [
  ...readmes.map((file) => resolve(root, file)),
  ...readdirSync(brandingDirectory)
    .filter((file) => file.endsWith(".svg"))
    .map((file) => resolve(brandingDirectory, file)),
];

for (const file of themedFiles) {
  if (!existsSync(file)) continue;
  const content = readFileSync(file, "utf8");
  const fileLabel = relative(root, file);

  for (const match of content.matchAll(/#([0-9a-f]{6})\b/gi)) {
    const hex = match[1];
    const red = Number.parseInt(hex.slice(0, 2), 16);
    const green = Number.parseInt(hex.slice(2, 4), 16);
    const blue = Number.parseInt(hex.slice(4, 6), 16);

    if (red !== green || green !== blue) {
      errors.push(`${fileLabel}: non-monochrome color "#${hex}"`);
    }
  }
}

const workflowsDirectory = resolve(root, ".github/workflows");
for (const name of readdirSync(workflowsDirectory).filter((file) => /\.ya?ml$/.test(file))) {
  const workflow = readFileSync(resolve(workflowsDirectory, name), "utf8");
  const usesPattern = /^\s*-?\s*uses:\s*([^\s#]+)/gm;

  for (const match of workflow.matchAll(usesPattern)) {
    const reference = match[1];
    const separator = reference.lastIndexOf("@");
    const revision = separator === -1 ? "" : reference.slice(separator + 1);

    if (!/^[0-9a-f]{40}$/.test(revision)) {
      errors.push(`${name}: action is not pinned to a full commit SHA: "${reference}"`);
    }
  }
}

if (errors.length > 0) {
  console.error("Validation failed:");
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

console.log(`Validation passed: ${localReferences} local references checked, workflow actions are pinned.`);
