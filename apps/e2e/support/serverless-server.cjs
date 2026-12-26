// Runs the API exactly as Vercel does — the serverless handler from /api/index.js, in inline
// mode with no worker — behind a plain HTTP server. A timer stands in for the external cron.
const http = require('node:http');
const handler = require('../../../api/index.js');

const port = Number(process.env.API_PORT);
http
  .createServer((req, res) => void handler(req, res))
  .listen(port, () => {
    console.log(`serverless API on :${port} (ASYNC_MODE=${process.env.ASYNC_MODE})`);
  });

setInterval(() => {
  fetch(`http://localhost:${port}/api/v1/internal/maintenance`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
  }).catch(() => {});
}, 20_000).unref?.();
