import { createInterface } from 'node:readline/promises';
import { agentsRoot, claudeRoot, compareFolders, printAudit, createSyncPlan, applySyncPlan } from './skills-common.mjs';

let prompt;
try {
  const report = await compareFolders(agentsRoot, claudeRoot);
  printAudit(report);
  if (report.changes.length || !report.left.exists || !report.right.exists) {
    if (!process.stdin.isTTY) throw new Error('Run sync:skills in an interactive terminal.');
    prompt = createInterface({ input: process.stdin, output: process.stdout });
    prompt.on('SIGINT', () => {
      console.log('\nSync cancelled.');
      prompt.close();
      process.exit(130);
    });

    async function choose(question, options) {
      while (true) {
        const answer = (await prompt.question(question)).trim().toLowerCase();
        if (answer === 'q' || answer === 'quit') throw new Error('Sync cancelled; no files changed.');
        if (options[answer]) return options[answer];
        console.log('Choose one of the listed options, or q to cancel.');
      }
    }

    console.log('\n1. Claude dominant: mirror .claude/skills into .agents/skills (removes agents-only paths).');
    console.log('2. Agents dominant: mirror .agents/skills into .claude/skills (removes Claude-only paths).');
    console.log('3. Merge: keep unique paths from both folders; choose a winner for each conflict.');
    const mode = await choose('Choose 1, 2, or 3 (q to cancel): ', {
      1: 'claude',
      claude: 'claude',
      2: 'agents',
      agents: 'agents',
      3: 'merge',
      merge: 'merge',
    });
    const operations = await createSyncPlan(report, mode, async (change) => {
      console.log(`\nConflict: ${change.path} (agents: ${change.left.type}, Claude: ${change.right.type})`);
      if (change.reason === 'type') console.log('Choosing a side replaces the other path and its subtree.');
      return choose('Keep [a]gents or [c]laude (q to cancel): ', {
        a: 'agents',
        agents: 'agents',
        c: 'claude',
        claude: 'claude',
      });
    });
    // Collect all choices before changing files, so cancellation leaves both folders untouched.
    prompt.close();
    await applySyncPlan(report, operations);
    const result = await compareFolders(agentsRoot, claudeRoot);
    if (result.changes.length) throw new Error('Folders still differ; run audit:skills for details.');
    console.log('Skills synced. Both folders match.');
  }
} catch (error) {
  console.error(`Sync failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  prompt?.close();
}
