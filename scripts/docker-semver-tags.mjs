#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

function readVersionFromPackageJson() {
  const packageJsonPath = path.resolve(process.cwd(), "package.json");
  const raw = fs.readFileSync(packageJsonPath, "utf8");
  const parsed = JSON.parse(raw);
  return parsed.version;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--version") {
      args.version = argv[i + 1];
      i += 1;
      continue;
    }
    if (token === "--image") {
      args.image = argv[i + 1];
      i += 1;
      continue;
    }
  }
  return args;
}

function parseSemver(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? "");
  if (!match) {
    throw new Error(
      `Expected strict semver MAJOR.MINOR.PATCH, got: "${version ?? ""}".`,
    );
  }
  return {
    major: match[1],
    minor: match[2],
    patch: match[3],
  };
}

function formatCommands(image, version, major, minor) {
  const shortMinor = `${major}.${minor}`;
  return [
    `docker tag ${image}:${version} ${image}:${shortMinor}`,
    `docker tag ${image}:${version} ${image}:${major}`,
    `docker tag ${image}:${version} ${image}:latest`,
  ];
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const image = args.image ?? "landing-processor";
  const version = args.version ?? readVersionFromPackageJson();
  const { major, minor } = parseSemver(version);
  const commands = formatCommands(image, version, major, minor);

  process.stdout.write(
    [
      `# Release tags for ${image}:${version}`,
      `export IMAGE_TAG=${version}`,
      `docker compose build`,
      ...commands,
      "",
      "# optional push:",
      `docker push ${image}:${version}`,
      `docker push ${image}:${major}.${minor}`,
      `docker push ${image}:${major}`,
      `docker push ${image}:latest`,
      "",
    ].join("\n"),
  );
}

main();
