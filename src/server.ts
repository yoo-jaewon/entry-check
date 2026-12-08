// Entry point for Vercel (Hono zero-config). Static files in public/ are served by the platform.
import { Hono } from 'hono';
import { claudeModel } from './claude.js';
import { makeApp } from './core.js';

// Without a key the app still collects real evidence (GitHub, YouTube, demo) and says that verdicts need a key.
const model = process.env.ANTHROPIC_API_KEY ? claudeModel() : undefined;

const app = new Hono();
// public/ is served by the platform CDN, but not at '/', so hand back the static index page.
app.get('/', async (c) => {
  const page = await fetch(new URL('/index.html', c.req.url));
  return new Response(page.body, { status: page.status, headers: { 'content-type': 'text/html; charset=utf-8' } });
});
app.route('/', makeApp(model, fetch));
export default app;
