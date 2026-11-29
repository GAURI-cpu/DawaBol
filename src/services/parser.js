/*
 * parser.js — the browser's parser (public/js/parser, native ES modules) for the server.
 * The server and the app share one parser, so a spoken order means the same thing in both
 * (decide(), salt-name matching, phon() and similarity()). Node 20.19+ loads ES modules with require().
 */
'use strict';
module.exports = require('../../public/js/parser/index.js');
