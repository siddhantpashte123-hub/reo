'use strict';
/** Programmatic entry point for Reo Code. */

const { runAgent } = require('./agent');
const { runSetup, isConfigured } = require('./setup');
const { startWebServer } = require('./web');
const { resolveClient, streamChat, ping } = require('./llm');
const config = require('./config');
const tools = require('./tools');
const { VERSION, NAME } = require('./version');

module.exports = {
  VERSION,
  NAME,
  runAgent,
  runSetup,
  isConfigured,
  startWebServer,
  resolveClient,
  streamChat,
  ping,
  config,
  tools,
};
