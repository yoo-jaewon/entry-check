// Usage: npx tsx src/cli.ts rules.txt submission.json
import { readFileSync } from 'node:fs';
import { claudeModel } from './claude';
import { runCheck } from './pipeline';

const [rulesPath, subPath] = process.argv.slice(2);
if (!rulesPath || !subPath) {
  console.error('Usage: tsx src/cli.ts <rules.txt> <submission.json>');
  process.exit(1);
}
const report = await runCheck(
  { model: claudeModel(), fetch, githubToken: process.env.GITHUB_TOKEN },
  readFileSync(rulesPath, 'utf8'),
  JSON.parse(readFileSync(subPath, 'utf8'))
);
console.log(JSON.stringify(report, null, 2));
