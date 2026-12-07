'use strict';
// Opening the music player from the home window: which program goes with which
// platform, and that a failure is only ever a logged false.
// Nothing real is started: shell and child_process are fakes that record the call.
const test = require('node:test');
const assert = require('node:assert/strict');

const player = require('../lib/player');

// shell: what openPath / openExternal were asked to open.
function fakeShell({ openPath = '', openExternal = null } = {}) {
  const calls = [];
  return {
    calls,
    shell: {
      openPath(target) {
        calls.push(['openPath', target]);
        return Promise.resolve(typeof openPath === 'function' ? openPath(target) : openPath);
      },
      openExternal(url) {
        calls.push(['openExternal', url]);
        if (typeof openExternal === 'function') return openExternal(url);
        if (openExternal instanceof Error) return Promise.reject(openExternal);
        return Promise.resolve();
      },
    },
  };
}

// child_process.execFile, calling back with what `reply` says. A reply is
// { code, stdout, stderr } (code 0: it worked) or { throws }.
function fakeChild(replies = {}) {
  const calls = [];
  return {
    calls,
    // The command (or "command arg") this run was told to open.
    commands: () => calls.map(([command, args]) => `${command} ${args.join(' ')}`.trim()),
    childProcess: {
      execFile(command, args, options, callback) {
        calls.push([command, args, options]);
        const reply = replies[command] || replies[`${command} ${args.join(' ')}`] || { code: 0, stdout: '' };
        if (reply.throws) throw reply.throws;
        setImmediate(() => {
          if (reply.code === 0) callback(null, reply.stdout || '', reply.stderr || '');
          else callback(Object.assign(new Error(reply.message || `${command} failed`), { code: reply.code }), reply.stdout || '', reply.stderr || '');
        });
      },
    },
  };
}

test('canOpenPlayer: macOS and Windows, and nowhere else', () => {
  assert.equal(player.canOpenPlayer('darwin'), true);
  assert.equal(player.canOpenPlayer('win32'), true);
  assert.equal(player.canOpenPlayer('linux'), false);
  assert.equal(player.canOpenPlayer('freebsd'), false);
});

test('macOS: opens the Music app by path, and nothing else', async () => {
  const { shell, calls } = fakeShell();
  const child = fakeChild();
  assert.equal(await player.openPlayer({ platform: 'darwin', shell, childProcess: child.childProcess }), true);
  assert.deepEqual(calls, [['openPath', player.MUSIC_APP]]);
  assert.deepEqual(child.commands(), [], 'no program is started when the app opens');
});

test('macOS: falls back to `open -a Music`, and says so when both fail', async () => {
  const fellBack = fakeShell({ openPath: 'The file does not exist.' });
  const child = fakeChild({ open: { code: 0 } });
  assert.equal(await player.openPlayer({ platform: 'darwin', shell: fellBack.shell, childProcess: child.childProcess }), true);
  assert.deepEqual(fellBack.calls, [['openPath', player.MUSIC_APP]]);
  assert.deepEqual(child.calls.map(([command, args]) => [command, args]), [['open', ['-a', 'Music']]]);
  assert.equal(child.calls[0][2].timeout > 0, true, 'a stuck program gives up');

  const logs = [];
  const nothing = fakeShell({ openPath: () => { throw new Error('no Finder'); } });
  const alsoNothing = fakeChild({ open: { code: 1, message: 'Unable to find application' } });
  assert.equal(
    await player.openPlayer({ platform: 'darwin', shell: nothing.shell, childProcess: alsoNothing.childProcess, log: (m) => logs.push(m) }),
    false,
  );
  assert.ok(logs.some((m) => m.includes('no Finder')));
  assert.ok(logs.some((m) => m.includes('Unable to find application')));
  assert.ok(logs.some((m) => m.includes('could not open the Music app')));
});

test('Windows: the installed Apple Music app, by its AppUserModelID', async () => {
  const { shell, calls } = fakeShell();
  const child = fakeChild({ 'powershell.exe': { code: 0, stdout: '1\r\n' } });
  assert.equal(await player.openPlayer({ platform: 'win32', shell, childProcess: child.childProcess }), true);
  assert.deepEqual(child.calls.map(([command, args]) => [command, args]), [
    ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "(Get-AppxPackage -Name 'AppleInc.AppleMusicWin*' | Measure-Object).Count"]],
    ['explorer.exe', [`shell:AppsFolder\\${player.WINDOWS_APP_ID}`]],
  ]);
  assert.equal(player.WINDOWS_APP_ID, 'AppleInc.AppleMusicWin_nzyj5cx40ttqa!App');
  assert.deepEqual(calls, [], 'the Store page stays closed');
});

test('Windows: explorer\'s exit code 1 is not a failure (it always says 1)', async () => {
  const { shell, calls } = fakeShell();
  const child = fakeChild({
    'powershell.exe': { code: 0, stdout: '1' },
    'explorer.exe': { code: 1, message: 'explorer.exe exited with 1' },
  });
  assert.equal(await player.openPlayer({ platform: 'win32', shell, childProcess: child.childProcess }), true);
  assert.deepEqual(calls, [], 'a started app never opens the Store page too');
});

test('Windows: a PC without Apple Music gets its Microsoft Store page', async () => {
  const { shell, calls } = fakeShell();
  const child = fakeChild({ 'powershell.exe': { code: 0, stdout: '0' } });
  assert.equal(await player.openPlayer({ platform: 'win32', shell, childProcess: child.childProcess }), true);
  assert.deepEqual(child.commands(), [
    `powershell.exe -NoProfile -NonInteractive -Command (Get-AppxPackage -Name 'AppleInc.AppleMusicWin*' | Measure-Object).Count`,
  ], 'nothing is started when the app is not there');
  assert.deepEqual(calls, [['openExternal', player.WINDOWS_STORE_PAGE]]);
  assert.equal(player.WINDOWS_STORE_PAGE, 'ms-windows-store://pdp/?productid=9PFHDD62MXS1');
});

test('Windows: when the check cannot answer, it tries the app and falls back to the Store', async () => {
  const checked = fakeShell();
  const noPowerShell = fakeChild({ 'powershell.exe': { code: 1, message: 'Access is denied' } });
  assert.equal(await player.openPlayer({ platform: 'win32', shell: checked.shell, childProcess: noPowerShell.childProcess }), true);
  assert.deepEqual(noPowerShell.commands().map((c) => c.split(' ')[0]), ['powershell.exe', 'explorer.exe'], 'unknown: try to open it');

  const { shell, calls } = fakeShell();
  const noExplorer = fakeChild({
    'powershell.exe': { code: 0, stdout: '1' },
    'explorer.exe': { code: 'ENOENT', message: 'spawn explorer.exe ENOENT' },
  });
  assert.equal(await player.openPlayer({ platform: 'win32', shell, childProcess: noExplorer.childProcess }), true);
  assert.deepEqual(calls, [['openExternal', player.WINDOWS_STORE_PAGE]], 'explorer could not run: the Store page');

  // execFile itself throwing (a blocked or missing program) is the same story.
  const broken = fakeChild({ 'powershell.exe': { throws: new Error('blocked') }, 'explorer.exe': { throws: new Error('blocked') } });
  const again = fakeShell();
  assert.equal(await player.openPlayer({ platform: 'win32', shell: again.shell, childProcess: broken.childProcess }), true);
  assert.deepEqual(again.calls, [['openExternal', player.WINDOWS_STORE_PAGE]]);
});

test('nothing is thrown, ever: no shell, no child_process, an unsupported platform', async () => {
  const logs = [];
  const log = (m) => logs.push(m);
  assert.equal(await player.openPlayer({ platform: 'linux', log }), false);
  assert.ok(logs.some((m) => m.includes('not supported on linux')));
  assert.equal(await player.openPlayer({ platform: 'darwin', log }), false);
  assert.equal(await player.openPlayer({ platform: 'win32', log }), false);

  const rejected = fakeShell({ openExternal: new Error('no Store') });
  const notInstalled = fakeChild({ 'powershell.exe': { code: 0, stdout: '0' } });
  const more = [];
  assert.equal(
    await player.openPlayer({ platform: 'win32', shell: rejected.shell, childProcess: notInstalled.childProcess, log: (m) => more.push(m) }),
    false,
  );
  assert.ok(more.some((m) => m.includes('could not open the Microsoft Store page')));

  // openPath itself rejecting (Electron shouldn't, but a page's button must not care).
  const throwingShell = {
    openPath: () => Promise.reject(new Error('nope')),
    openExternal: () => Promise.reject(new Error('nope')),
  };
  assert.equal(await player.openPlayer({ platform: 'darwin', shell: throwingShell, childProcess: fakeChild().childProcess }), true,
    'the app is still opened by `open -a Music`');
  assert.equal(await player.openPlayer({ platform: 'win32', shell: throwingShell }), false);
});
