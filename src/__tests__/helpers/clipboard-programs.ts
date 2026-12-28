import { EventEmitter } from "node:events";

export interface Answer { status: number; stdout: Buffer }
/** A program that only writes something and ends, in the place of a started one. `answer` gives nothing for one that never ends. */
export function answering(answer: Answer | undefined) {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), killed: false, signals: [] as string[],
        kill(signal = "SIGTERM") { this.signals.push(signal); this.killed = true; return true; }, unref() { /* nothing runs */ } });
    if (answer) queueMicrotask(() => {
        if (answer.stdout.length) child.stdout.emit("data", answer.stdout);
        child.emit("exit", answer.status);
        child.emit("close", answer.status);
    });
    return child;
}
export const hostPrograms = ["xclip", "wl-paste", "osascript", "pbpaste", "pngpaste"];
