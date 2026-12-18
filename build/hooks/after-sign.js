'use strict';
// electron-builder afterSign hook: castLabs VMP signing of Windows builds (see vmp.js).
exports.default = (context) => require('./vmp').sign(context, 'afterSign');
