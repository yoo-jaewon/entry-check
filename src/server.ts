// Entry point for Vercel (Hono zero-config). Static files in public/ are served by the platform.
import { Hono } from 'hono';
import { claudeModel } from './claude.js';
import { makeApp } from './core.js';
import type { Model } from './types.js';

const live = Boolean(process.env.ANTHROPIC_API_KEY);
const offline: Model = {
  extractChecklist: async () => {
    throw new Error('Live checks are paused on this deployment. Open a saved example report instead.');
  },
  review: async () => {
    throw new Error('Live checks are paused on this deployment.');
  },
};

const app = new Hono();
// public/ is served by the platform CDN, but not at '/', so hand back the static index page.
app.get('/', async (c) => {
  const page = await fetch(new URL('/index.html', c.req.url));
  return new Response(page.body, { status: page.status, headers: { 'content-type': 'text/html; charset=utf-8' } });
});
app.route('/', makeApp(live ? claudeModel() : offline, fetch, live));
export default app;
