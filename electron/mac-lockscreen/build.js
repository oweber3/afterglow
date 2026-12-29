'use strict';

const { execFileSync } = require('node:child_process');
const { mkdirSync } = require('node:fs');
const path = require('node:path');

function build(arch) {
  const target = { arm64: 'arm64', x64: 'x86_64' }[arch];
  if (!target) throw new Error(`Unsupported Mac architecture: ${arch}`);
  const output = path.join(__dirname, 'dist', arch);
  mkdirSync(output, { recursive: true });
  execFileSync('xcrun', ['swiftc', '-O', '-target', `${target}-apple-macos13.0`,
    '-framework', 'AppKit', '-framework', 'WebKit', path.join(__dirname, 'main.swift'),
    '-o', path.join(output, 'afterglow-lockscreen')], { stdio: 'inherit' });
}

module.exports = ({ electronPlatformName, arch }) => {
  if (electronPlatformName === 'darwin') build(require('builder-util').Arch[arch]);
};

if (require.main === module) build(process.arch);
