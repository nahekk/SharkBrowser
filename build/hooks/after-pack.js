'use strict';
// electron-builder afterPack hook: castLabs VMP signing (see vmp.js).
exports.default = (context) => require('./vmp').sign(context, 'afterPack');
