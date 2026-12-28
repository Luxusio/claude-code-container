import { spawn } from "child_process";

/** A picture may have this many bytes. */
export const MAX_CLIPBOARD_READ_BYTES = 32 * 1024 * 1024;

export interface HostRead {
    stdout: Buffer;
    status: number;
    /** There was no answer in time. That does not mean that the clipboard is empty. */
    late?: true;
    /** There is more than was asked for. */
    large?: true;
}
export interface HostReadLimits { timeout?: number; most?: number; env?: NodeJS.ProcessEnv }

/** Runs a program that shows a part of the clipboard. The server answers others meanwhile: the owner of the clipboard may be
 *  a program that hangs, and then this one never ends by itself. */
export function readHostProgram(command: string, args: readonly string[], { timeout = 5000, most = MAX_CLIPBOARD_READ_BYTES, env }: HostReadLimits = {}): Promise<HostRead> {
    return new Promise(resolve => {
        const nothing: HostRead = { stdout: Buffer.alloc(0), status: 1 };
        try {
            const child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true, ...(env ? { env } : {}) });
            const chunks: Buffer[] = [];
            let size = 0;
            const abandon = (answer: HostRead) => {
                clearTimeout(timer);
                try { child.kill("SIGKILL"); } catch { /* it has ended */ }
                resolve(answer);
            };
            const timer = setTimeout(() => abandon({ ...nothing, late: true }), timeout);
            child.stdout!.on("data", (chunk: Buffer) => {
                size += chunk.length;
                if (size > most) abandon({ ...nothing, large: true }); else chunks.push(chunk);
            });
            child.on("close", code => { clearTimeout(timer); resolve({ stdout: Buffer.concat(chunks), status: code ?? 1 }); });
            child.on("error", () => { clearTimeout(timer); resolve(nothing); });
        } catch { resolve(nothing); }
    });
}

/** `pbcopy` and `pbpaste` take the encoding from here. An app that was not started in a terminal has none, and LC_ALL would win over LC_CTYPE. */
export function utf8Environment(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...from, LC_CTYPE: "UTF-8" };
    delete env.LC_ALL;
    return env;
}

/** The questions to the clipboard of a Linux desktop. */
export const linuxClipboard = {
    "linux-x11": {
        targets: ["xclip", ["-selection", "clipboard", "-t", "TARGETS", "-o"]],
        text: ["xclip", ["-selection", "clipboard", "-o"]],
        as: (type: string) => ["xclip", ["-selection", "clipboard", "-t", type, "-o"]],
    },
    // Without --no-newline wl-paste ends every text with a line break that nobody copied.
    "linux-wayland": {
        targets: ["wl-paste", ["--list-types"]],
        text: ["wl-paste", ["--no-newline"]],
        as: (type: string) => ["wl-paste", ["--no-newline", "--type", type]],
    },
} as const satisfies Record<string, { targets: Question; text: Question; as(type: string): Question }>;
export type Question = readonly [command: string, args: readonly string[]];
export type LinuxClipboard = keyof typeof linuxClipboard;

/** Which screen the clipboard belongs to that a program with this environment reaches. Empty: none. */
export const linuxDisplay = (env: NodeJS.ProcessEnv = process.env) => env.WAYLAND_DISPLAY ? "wayland:" + env.WAYLAND_DISPLAY : env.DISPLAY ? "x11:" + env.DISPLAY : "";

/** Opens an address in the browser. With some window managers `xdg-open` runs the browser itself and ends with it, so whoever
 *  still runs after a moment has done its work. */
export function openDetached(command: string, args: readonly string[], patience = 3000): Promise<boolean> {
    return new Promise(resolve => {
        try {
            // In a group of its own: the browser stays when this server ends.
            const child = spawn(command, args, { stdio: "ignore", detached: true, shell: false, windowsHide: true });
            const finish = (opened: boolean) => { clearTimeout(timer); child.unref(); resolve(opened); };
            const timer = setTimeout(() => finish(true), patience);
            child.once("error", () => finish(false));
            child.once("exit", code => finish(code === 0));
        } catch { resolve(false); }
    });
}

/** Finds the line with which a helper ends its answer. Only what is new is searched, because an answer with a picture comes in
 *  many hundred pieces. */
export function untilLine(mark: string): (text: string) => string | undefined {
    const pieces: string[] = [], line = new RegExp(`\\r?\\n${mark.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\r?\\n`);
    // As if the answer began after a line break. This much of what came before can belong to the line that is looked for.
    let end = "\n", length = 0;
    const kept = mark.length + 4;
    return text => {
        pieces.push(text);
        const searched = end + text, found = line.exec(searched);
        if (found) return pieces.join("").slice(0, Math.max(0, length - end.length + found.index));
        length += text.length;
        end = searched.slice(-kept);
        return undefined;
    };
}
