// Local run: npm start (reads .env if present).
import { serve } from '@hono/node-server';
import { makeApp } from './core.js';
import { claudeModel } from './claude.js';

const port = Number(process.env.PORT ?? 8787);
serve({ fetch: makeApp(claudeModel()).fetch, port });
console.log(`Entry Check on http://localhost:${port}`);
