// Runs only the evidence collectors against the real internet (no model, no key needed).
import { collectFacts } from '../src/evidence.js';
const [repoUrl, videoUrl, demoUrl] = process.argv.slice(2);
const facts = await collectFacts(fetch, { title: 'live check', description: '', repoUrl, videoUrl, demoUrl }, process.env.GITHUB_TOKEN);
for (const f of facts) console.log(f.id, f.source.padEnd(6), f.text);
