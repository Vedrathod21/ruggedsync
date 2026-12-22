/**
 * Vercel Serverless Function Entrypoint
 * Reuses the hardened Express 5 application exported by ../server.js.
 */
const { app } = require("../server.js");

module.exports = app;
