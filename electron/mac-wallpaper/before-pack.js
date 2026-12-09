'use strict';

const buildOverlay = require('../mac-lockscreen/build');
const { build } = require('./build');

module.exports = (context) => {
  if (context.electronPlatformName === 'darwin' && require('builder-util').Arch[context.arch] === 'arm64') {
    build();
  } else {
    buildOverlay(context);
  }
};
