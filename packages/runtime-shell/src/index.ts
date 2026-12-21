import type { Runtime } from "@ccc/extension-sdk";

// Non-interactive commands use literal argv. An interpreter must be selected explicitly.
export const shell: Runtime = {
    id: "shell", version: "1.0.0", sdk: 1,
    command: argv => [...argv],
};
