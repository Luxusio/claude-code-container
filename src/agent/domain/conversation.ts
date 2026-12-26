/** The CLIs that open a conversation by its ID. */
export const talkRuntimes = ["claude","codex","gemini","antigravity","opencode"] as const;
export type TalkRuntime = typeof talkRuntimes[number];
/** What these tools use as an ID. It becomes an argument of a command, so it never begins like an option. */
export const conversationId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
