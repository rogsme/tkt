## CI gate

- Gate checks: every check reported for the head.
- Advisory checks: none. Their comments are review feedback; their status is not the gate.
- Path filters: none: every change runs them. A head whose diff touches none of these paths legitimately reports no gate checks; treat that as a pass only after confirming it from the changed files, and say so wherever CI evidence would go.
- No CI: not applicable.
- Automation that moves the base branch: a bot commits generated docs to the base after every merge.
- Generated paths: `docs/wiki/`. A head contains the base when the base is an ancestor of it, or when every change the base made since their merge base is under these paths. Re-check that the head contains the base immediately before every push.
