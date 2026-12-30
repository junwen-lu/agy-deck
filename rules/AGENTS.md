# agy-solbar Experience Rules

- **Swarm board language & readability**: When running `/swarm`, write the swarm `title`, worker `brief`, `post_message` updates, and `plan.json` overview (`goal` / `tasks` / `threads`) in the user's conversation language (e.g., concise Chinese when the user speaks Chinese; English when the user speaks English). Keep file paths, CLI commands, branch names, and code identifiers verbatim.
- **Lead with the outcome in board posts**: Put the key status or conclusion in the first ~40 characters of each `post_message` so the single-line Swarm banner above the statusline stays readable without truncating the point.
