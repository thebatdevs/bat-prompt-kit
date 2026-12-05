import { resolve } from 'node:path';
import { agentsRoot, claudeRoot, compareFolders, printAudit } from './skills-common.mjs';

try {
  const args = process.argv.slice(2);
  if (args.length !== 0 && args.length !== 2) {
    throw new Error('Usage: node scripts/audit-skills.mjs [folder-a folder-b]');
  }
  const [left, right] = args.length ? args.map((path) => resolve(path)) : [agentsRoot, claudeRoot];
  const report = await compareFolders(left, right);
  printAudit(report, left, right);
  process.exitCode = report.changes.length || !report.left.exists || !report.right.exists ? 1 : 0;
} catch (error) {
  console.error(`Audit failed: ${error.message}`);
  process.exitCode = 2;
}
