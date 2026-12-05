import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { applySyncPlan, compareFolders, createSyncPlan } from './skills-common.mjs';

test('audit CLI uses distinct exit codes for matches, mismatches, and errors', async (t) => {
  const f = await fixture(t);
  const script = fileURLToPath(new URL('./audit-skills.mjs', import.meta.url));
  const audit = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  assert.equal(audit(f.left, f.right).status, 0);
  await f.put('agents', 'SKILL.md', 'skill');
  const different = audit(f.left, f.right);
  assert.equal(different.status, 1);
  assert.match(different.stdout, /Only in .*SKILL.md/);
  assert.equal(audit(f.left).status, 2);
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'skill-sync-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const left = join(root, 'agents');
  const right = join(root, 'claude');
  await mkdir(left);
  await mkdir(right);
  async function put(side, path, content) {
    const target = join(side === 'agents' ? left : right, path);
    await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, content);
  }
  return { left, right, put, compare: () => compareFolders(left, right) };
}

test('audit detects content, missing subtree, type and symlink differences', async (t) => {
  const f = await fixture(t);
  await f.put('agents', 'same.md', 'same');
  await f.put('claude', 'same.md', 'same');
  await f.put('agents', 'changed.md', 'agents');
  await f.put('claude', 'changed.md', 'claude');
  await f.put('agents', 'unique/SKILL.md', 'unique');
  await f.put('agents', 'shape', 'file');
  await f.put('claude', 'shape/nested.md', 'directory');
  await symlink('same.md', join(f.left, 'link'));
  await symlink('changed.md', join(f.right, 'link'));
  const report = await f.compare();
  assert.deepEqual(
    report.changes.map(({ path, reason }) => [path, reason]),
    [
      ['changed.md', 'content'],
      ['link', 'content'],
      ['shape', 'type'],
      ['unique', 'left-only'],
    ],
  );
  assert.equal(await readFile(join(f.right, 'changed.md'), 'utf8'), 'claude');
});

for (const mode of ['agents', 'claude']) {
  test(`${mode} dominance mirrors content and removes destination-only paths`, async (t) => {
    const f = await fixture(t);
    await f.put('agents', 'conflict.md', 'agents');
    await f.put('claude', 'conflict.md', 'claude');
    await f.put('agents', 'agents-only/SKILL.md', 'agents');
    await f.put('claude', 'claude-only/SKILL.md', 'claude');
    const report = await f.compare();
    const plan = await createSyncPlan(report, mode);
    await applySyncPlan(report, plan);
    const result = await f.compare();
    assert.deepEqual(result.changes, []);
    assert.equal(result.left.entries.has(`${mode}-only/SKILL.md`), true);
    assert.equal(result.left.entries.has(`${mode === 'agents' ? 'claude' : 'agents'}-only`), false);
    assert.equal(await readFile(join(f.left, 'conflict.md'), 'utf8'), mode);
  });
}

test('merge preserves unique nested files and applies explicit conflict choices', async (t) => {
  const f = await fixture(t);
  await f.put('agents', 'shared/agents.md', 'agents');
  await f.put('claude', 'shared/claude.md', 'claude');
  await f.put('agents', 'shared/conflict.md', 'agents');
  await f.put('claude', 'shared/conflict.md', 'claude');
  await f.put('agents', 'shape', 'file');
  await f.put('claude', 'shape/nested.md', 'directory');
  const report = await f.compare();
  const conflicts = [];
  const plan = await createSyncPlan(report, 'merge', async (change) => {
    conflicts.push(change.path);
    return 'claude';
  });
  assert.deepEqual(conflicts, ['shape', 'shared/conflict.md']);
  await applySyncPlan(report, plan);
  assert.deepEqual((await f.compare()).changes, []);
  for (const name of ['agents', 'claude', 'conflict']) {
    assert.equal(await readFile(join(f.left, `shared/${name}.md`), 'utf8'), name === 'agents' ? 'agents' : 'claude');
  }
  assert.equal(await readFile(join(f.left, 'shape/nested.md'), 'utf8'), 'directory');
});

test('cancelled merge planning leaves files untouched', async (t) => {
  const f = await fixture(t);
  await f.put('agents', 'a-only.md', 'unique');
  await f.put('agents', 'conflict.md', 'agents');
  await f.put('claude', 'conflict.md', 'claude');
  const report = await f.compare();
  await assert.rejects(
    createSyncPlan(report, 'merge', () => {
      throw new Error('cancelled');
    }),
    /cancelled/,
  );
  assert.deepEqual((await f.compare()).changes, report.changes);
});

test('missing dominant folders are rejected and merge creates missing folders', async (t) => {
  const f = await fixture(t);
  await f.put('agents', 'SKILL.md', 'skill');
  await rm(f.right, { recursive: true });
  const report = await f.compare();
  assert.equal(report.right.exists, false);
  await assert.rejects(createSyncPlan(report, 'claude'), /does not exist/);
  await applySyncPlan(report, await createSyncPlan(report, 'merge'));
  assert.deepEqual((await f.compare()).changes, []);
});
