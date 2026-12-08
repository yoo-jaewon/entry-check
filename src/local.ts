// Local run: npm start (reads .env if present). Without ANTHROPIC_API_KEY it runs evidence-only, like the deployment.
import { serve } from '@hono/node-server';
import { makeApp } from './core.js';
import { claudeModel } from './claude.js';

const port = Number(process.env.PORT ?? 8787);
const model = process.env.ANTHROPIC_API_KEY ? claudeModel() : undefined;
serve({ fetch: makeApp(model).fetch, port });
console.log(`Entry Check on http://localhost:${port} (${model ? 'full' : 'evidence-only, no ANTHROPIC_API_KEY'})`);
