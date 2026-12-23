# Automatic commits of agents

Decided by the user on 2026-12-23: an agent commits by itself after each unit of work. The history is how the user reviews it (`doc/git/GUIDE__git-panel.md`).

- CCC never runs `git commit` for an agent. It tells the agent the rule together with the user's prompt (`src/agent/domain/commits.ts`), through the prompt hook that also brings messages. So the files of the project and the settings of the CLI stay as they are.
- The whole rule goes out with the first prompt of a conversation, then one line with each prompt. That line also outlives a summary of the conversation.
- The rule: only what the agent changed, by path; never the changes that were there before; never push, amend, rebase or change branches. Instructions of the user and of the project come first.
- Setting: "에이전트가 작업 한 단위마다 커밋", `sessions.commit` in `config.json`, on if missing. A change counts from the next prompt, also in running sessions. An agent that knew the rule hears once that it no longer holds.

## Limits

- It is an instruction to a model, not a lock. Nothing stops an agent from committing too much or not at all. No real CLI was used to check how well the models follow it.
- Antigravity has no prompt hook, so it hears nothing and keeps its own habits. Shells are not concerned.
- Commits have the Git identity of the place where the agent runs. Without one the agent must not invent it and says so.
