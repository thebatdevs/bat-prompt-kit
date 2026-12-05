# Skill folder commands

Run these commands from the repository root:

- `pnpm audit:skills` compares `.agents/skills` and `.claude/skills` without changing files. It lists missing paths,
  different file contents, and file-type or symlink-target mismatches. A listed directory includes its entire subtree.
  Exit codes: `0` for matching folders, `1` for differences or missing folders, and `2` for an audit error.
- `pnpm sync:skills` audits the folders, then prompts for Claude dominant, agents dominant, or merge. Dominant modes
  mirror the chosen folder and remove paths unique to the other folder. Merge copies unique paths both ways and asks
  which side to keep for every conflicting path. All conflict choices are collected before any files change. Enter `q`
  or press Ctrl+C to cancel.

You can also audit any two folders with `node scripts/audit-skills.mjs <folder-a> <folder-b>`. Comparisons include
hidden files and empty directories. Symlinks are compared and copied as links; their targets are not traversed. File
contents and entry types are compared; timestamps and permission differences are ignored.

Run the script checks with `node --test scripts/skills-common.test.mjs`.
