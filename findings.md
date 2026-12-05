# Findings

- SPEC.md fully defines an offline CommonJS program with 38 features.
- Current repository contains read-only model.json and Git metadata.
- Host Node version is v24.11.0; plain JavaScript in main.ts is compatible.
- Model is loaded once; curve delta rows become cumulative levels.
- Required main.ts revisions after initial creation: at least two.
- grade-local without --worktree grades the committed Git snapshot, requiring a local commit to include the new files.
