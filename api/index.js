// Vercel Function: every /api/* request is routed here (see vercel.json) and handled by the
// compiled NestJS app. The build step (`npm run build:vercel`) produces apps/api/dist.
module.exports = require('../apps/api/dist/serverless').default;
