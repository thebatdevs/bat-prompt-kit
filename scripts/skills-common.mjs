import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, readFile, readdir, readlink, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
export const agentsRoot = join(repositoryRoot, '.agents/skills');
export const claudeRoot = join(repositoryRoot, '.claude/skills');

async function snapshot(root) {
  const entries = new Map();
  let rootStat;
  try {
    rootStat = await lstat(root);
  } catch (error) {
    if (error.code === 'ENOENT') return { exists: false, entries };
    throw error;
  }
  if (!rootStat.isDirectory()) throw new Error(`Expected a directory: ${root}`);

  async function visit(relative = '') {
    for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
      const path = join(relative, entry.name);
      const absolute = join(root, path);
      if (entry.isDirectory()) {
        entries.set(path, { type: 'directory' });
        await visit(path);
      } else if (entry.isSymbolicLink()) {
        entries.set(path, { type: 'symlink', value: await readlink(absolute) });
      } else if (entry.isFile()) {
        const value = createHash('sha256')
          .update(await readFile(absolute))
          .digest('hex');
        entries.set(path, { type: 'file', value });
      } else {
        throw new Error(`Unsupported file type: ${absolute}`);
      }
    }
  }
  await visit();
  return { exists: true, entries };
}

export async function compareFolders(leftRoot, rightRoot) {
  const [left, right] = await Promise.all([snapshot(leftRoot), snapshot(rightRoot)]);
  const paths = [...new Set([...left.entries.keys(), ...right.entries.keys()])].sort((a, b) => a.localeCompare(b));
  const changes = [];
  const blocked = [];
  for (const path of paths) {
    // A missing directory or type conflict represents its entire subtree.
    if (blocked.some((parent) => path.startsWith(`${parent}/`))) continue;
    const a = left.entries.get(path);
    const b = right.entries.get(path);
    if (a?.type === b?.type && a?.value === b?.value) continue;
    const reason = !a ? 'right-only' : !b ? 'left-only' : a.type !== b.type ? 'type' : 'content';
    changes.push({ path, left: a, right: b, reason });
    if (a?.type === 'directory' || b?.type === 'directory') blocked.push(path);
  }
  return { leftRoot, rightRoot, left, right, changes };
}

export function printAudit(report, leftLabel = '.agents/skills', rightLabel = '.claude/skills') {
  console.log(`Comparing ${leftLabel} with ${rightLabel}`);
  if (!report.left.exists) console.log(`Missing folder: ${leftLabel}`);
  if (!report.right.exists) console.log(`Missing folder: ${rightLabel}`);
  for (const change of report.changes) {
    const detail = {
      'left-only': `Only in ${leftLabel}`,
      'right-only': `Only in ${rightLabel}`,
      type: `Type mismatch (${change.left?.type} vs ${change.right?.type})`,
      content: change.left?.type === 'symlink' ? 'Different symlink targets' : 'Different content',
    }[change.reason];
    console.log(`  ${detail}: ${change.path}`);
  }
  if (!report.changes.length && report.left.exists && report.right.exists) {
    console.log('Skills folders match.');
  } else {
    console.log(`${report.changes.length} differing path(s). Directory entries include their subtree.`);
  }
}

export async function createSyncPlan(report, mode, resolveConflict) {
  if (!['agents', 'claude', 'merge'].includes(mode)) throw new Error(`Unknown mode: ${mode}`);
  if (mode !== 'merge' && !report[mode === 'agents' ? 'left' : 'right'].exists) {
    throw new Error(`The dominant folder does not exist: ${mode}`);
  }
  const operations = [];
  for (const change of report.changes) {
    let winner = mode;
    if (mode === 'merge') {
      winner = !change.left ? 'claude' : !change.right ? 'agents' : await resolveConflict(change);
      if (!['agents', 'claude'].includes(winner)) throw new Error('Invalid conflict resolution.');
    }
    const fromLeft = winner === 'agents';
    const source = fromLeft ? change.left : change.right;
    operations.push({
      source: source ? join(fromLeft ? report.leftRoot : report.rightRoot, change.path) : null,
      destination: join(fromLeft ? report.rightRoot : report.leftRoot, change.path),
    });
  }
  return operations;
}

export async function applySyncPlan(report, operations) {
  await mkdir(report.leftRoot, { recursive: true });
  await mkdir(report.rightRoot, { recursive: true });
  for (const operation of operations) {
    await rm(operation.destination, { recursive: true, force: true });
    if (operation.source) {
      await mkdir(dirname(operation.destination), { recursive: true });
      await cp(operation.source, operation.destination, {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
      });
    }
    console.log(`${operation.source ? 'Copied' : 'Removed'}: ${operation.destination}`);
  }
}
