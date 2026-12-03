'use strict';
// "Report a problem" and "Suggest an idea": open this repo's GitHub issue forms
// (.github/ISSUE_TEMPLATE) in the browser, with the version and computer filled
// in on the bug form. No Electron here, so it can be tested; main.js opens it.

const { REPO } = require('./updates');

const TEMPLATES = Object.freeze({ bug: 'bug_report.yml', idea: 'feature_request.yml' });

function osName(platform) {
  if (platform === 'win32') return 'Windows';
  if (platform === 'darwin') return 'Mac';
  return null;
}

// kind: 'bug' or 'idea'. version: the app's version. platform: process.platform.
function issueUrl(kind, { version, platform } = {}) {
  const template = TEMPLATES[kind];
  if (!template) throw new Error(`unknown feedback kind: ${kind}`);
  const url = new URL(`https://github.com/${REPO.owner}/${REPO.repo}/issues/new`);
  url.searchParams.set('template', template);
  if (kind === 'bug') {
    if (version) url.searchParams.set('version', String(version));
    const os = osName(platform);
    if (os) url.searchParams.set('os', os);
  }
  return url.toString();
}

module.exports = { issueUrl, TEMPLATES };
