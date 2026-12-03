'use strict';
// "Report a problem" / "Suggest an idea" (lib/feedback.js): the issue form URLs,
// and that they match the forms in .github/ISSUE_TEMPLATE.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { issueUrl, TEMPLATES } = require('../lib/feedback');

const TEMPLATE_DIR = path.join(__dirname, '..', '..', '.github', 'ISSUE_TEMPLATE');

test('bug report opens the bug form with version and computer filled in', () => {
  const u = new URL(issueUrl('bug', { version: '0.4.2', platform: 'win32' }));
  assert.equal(u.origin + u.pathname, 'https://github.com/oweber3/afterglow/issues/new');
  assert.equal(u.searchParams.get('template'), 'bug_report.yml');
  assert.equal(u.searchParams.get('version'), '0.4.2');
  assert.equal(u.searchParams.get('os'), 'Windows');
  assert.equal(new URL(issueUrl('bug', { version: '1.0.0', platform: 'darwin' })).searchParams.get('os'), 'Mac');
});

test('unknown computers and missing versions are left blank', () => {
  const u = new URL(issueUrl('bug', { platform: 'linux' }));
  assert.equal(u.searchParams.has('version'), false);
  assert.equal(u.searchParams.has('os'), false);
});

test('idea opens the request form with nothing filled in', () => {
  const u = new URL(issueUrl('idea', { version: '0.4.2', platform: 'win32' }));
  assert.equal(u.searchParams.get('template'), 'feature_request.yml');
  assert.deepEqual([...u.searchParams.keys()], ['template']);
});

test('unknown kinds are refused', () => {
  assert.throws(() => issueUrl('spam'));
});

test('the templates and prefilled fields exist in .github/ISSUE_TEMPLATE', () => {
  for (const file of Object.values(TEMPLATES)) assert.ok(fs.existsSync(path.join(TEMPLATE_DIR, file)), file);
  const bug = fs.readFileSync(path.join(TEMPLATE_DIR, TEMPLATES.bug), 'utf8');
  assert.match(bug, /id: version\b/);
  assert.match(bug, /id: os\b/);
  assert.match(bug, /- Windows\b/);
  assert.match(bug, /- Mac\b/);
});
