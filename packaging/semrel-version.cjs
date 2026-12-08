// A semantic-release plugin with one job: say which version semantic-release picked,
// in a file, so .github/workflows/release.yml reads that instead of a line of the log.
// The log prints every commit subject too, so a subject written to look like the
// log's own line could win a parser; a file has no such decoys.
//
// Listed in .releaserc.json ("./packaging/semrel-version.cjs"), so it is part of both
// runs: the dry run that picks the version the builds are stamped with, and the real run
// that tags and publishes. Its position there does not matter.
//
//   verifyConditions: the pipeline started, nothing picked yet -> "none"
//   verifyRelease:    this is the version -> "1.2.3"
//
// semantic-release stops before verifyRelease when it finds nothing to release, so the
// file keeps "none": that is how "nothing to publish" is told apart from "the plugin
// never ran" (no file at all, which packaging/release-check.mjs treats as a failure,
// never as "nothing to publish").
//
// The path comes from AFTERGLOW_NEXT_VERSION_FILE (release.yml sets it).

const { writeFileSync } = require("node:fs");

const FILE_ENV = "AFTERGLOW_NEXT_VERSION_FILE";
const NONE = "none";

// The file to write: the variable, trimmed; null when it is not set.
function versionFile(env = process.env) {
  const file = env && env[FILE_ENV] ? String(env[FILE_ENV]).trim() : "";
  return file || null;
}

// Writes `version` to the file. A plugin that cannot say which version it picked has
// to fail the release (semantic-release then exits non-zero, which the workflow
// notices) rather than leave the run guessing.
function writeVersion(version, { env = process.env, logger = console } = {}) {
  const file = versionFile(env);
  if (!file) {
    throw new Error(`${FILE_ENV} is not set, so the next version has nowhere to be written`);
  }
  try {
    writeFileSync(file, `${version}\n`);
  } catch (err) {
    throw new Error(`could not write ${file} (${err && err.message ? err.message : err})`);
  }
  if (logger && typeof logger.log === "function") logger.log(`[semrel-version] ${file}: ${version}`);
}

module.exports = {
  FILE_ENV,
  NONE,
  versionFile,
  verifyConditions(pluginConfig, context = {}) {
    writeVersion(NONE, context);
  },
  verifyRelease(pluginConfig, context = {}) {
    const version = context.nextRelease && context.nextRelease.version;
    if (!version) throw new Error("semantic-release named no next version in verifyRelease");
    writeVersion(String(version), context);
  },
};
