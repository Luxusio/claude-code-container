/** `/name` or `/plugin:name`, alone or with words behind it. Users name their own ones in their language. A path goes on with another `/` or a dot. */
const command = /^\s*\/\p{L}[\p{L}\p{M}\p{N}_-]*(?::[\p{L}\p{M}\p{N}_-]+)*(?=\s|$)/u, slash = /^\s*\//, before = "Message: ";
/** Claude runs a text like this instead of reading it, and only its own terminal can do that. */
export const isCommand = (text: string) => command.test(text);
/** Claude takes every text that begins with `/` for a command. One that is none, such as a path, gets words before it. */
export const asWords = (text: string) => slash.test(text) && !isCommand(text) ? before + text.trimStart() : text;
/** For a place where nobody can give commands, so whatever stands there is meant as words. */
export const onlyWords = (text: string) => slash.test(text) ? before + text.trimStart() : text;
/** What the user said, without what `asWords` and `onlyWords` put before it. */
export const saidWords = (text: string) => text.startsWith(before + "/") ? text.slice(before.length) : text;
/** What the user hears when a command was not sent. */
export const commandWords = "Claude의 명령은 터미널에서만 실행됩니다. 터미널에 입력하세요. 명령이 아니라면 앞에 다른 말을 붙여 보내세요.";
