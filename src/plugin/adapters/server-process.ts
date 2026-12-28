import { spawn, type ChildProcess } from "node:child_process";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { endTree } from "../../process-tree.js";

export interface ServerProgram {
    command: string;
    args: string[];
    cwd: string;
    env: Record<string,string>;
    /** What it writes to its error output. */
    printed(text: string): void;
}
/** Time after the end of its input, and again after the request to end. */
const patience = 2000;

/** On macOS and Linux it leads a group, so that what it started, such as the server behind `npx`, ends with it. */
class GroupTransport implements Transport {
    onclose?: () => void;
    onerror?: (error: Error) => void;
    onmessage?: (message: JSONRPCMessage) => void;
    private child?: ChildProcess;
    private closed = Promise.resolve();
    private readonly buffer = new ReadBuffer();
    constructor(private readonly program: ServerProgram) {}
    start() {
        const {command,args,cwd,env,printed} = this.program;
        return new Promise<void>((resolve,reject) => {
            const child = this.child = spawn(command,args,{cwd,env:{...getDefaultEnvironment(),...env},stdio:["pipe","pipe","pipe"],detached:true});
            const told = (error: Error) => this.onerror?.(error);
            child.once("spawn",resolve);
            child.on("error",error => { reject(error); told(error); });
            this.closed = new Promise(done => {
                child.once("close",() => {
                    // Programs that it left behind belong to it.
                    void endTree(child.pid);
                    this.child = undefined;
                    this.buffer.clear();
                    done();
                    this.onclose?.();
                });
            });
            // Without a free file descriptor Node.js returns a process without streams. Its "error" event says why.
            child.stdin?.on("error",told);
            child.stdout?.on("error",told);
            child.stdout?.on("data",(chunk: Buffer) => { this.read(chunk); });
            child.stderr?.on("data",(chunk: Buffer) => { printed(chunk.toString("utf8")); });
        });
    }
    private read(chunk: Buffer) {
        try { this.buffer.append(chunk); }
        catch (error) {
            this.onerror?.(error as Error);
            void this.close();
            return;
        }
        for (;;) try {
            const message = this.buffer.readMessage();
            if (message === null) return;
            this.onmessage?.(message);
        } catch (error) { this.onerror?.(error as Error); }
    }
    send(message: JSONRPCMessage) {
        const stdin = this.child?.stdin;
        if (!stdin) return Promise.reject(new Error("Not connected"));
        return new Promise<void>(resolve => { if (stdin.write(serializeMessage(message))) resolve(); else stdin.once("drain",resolve); });
    }
    async close() {
        const {child} = this;
        if (!child) return;
        const isClosed = () => Promise.race([this.closed.then(() => true),new Promise<false>(done => { setTimeout(() => { done(false); },patience).unref(); })]);
        child.stdin?.end();
        if (await isClosed()) return;
        void endTree(child.pid,"SIGTERM");
        if (await isClosed()) return;
        void endTree(child.pid);
        await isClosed();
    }
}

/** Windows knows no groups. The children are found only while the program itself lives, so all of them end before the SDK ends it alone. */
class TreeTransport extends StdioClientTransport {
    override async close() {
        const {_process:child} = this as unknown as {_process?: ChildProcess};
        const end = setTimeout(() => { if (child?.exitCode === null && child.signalCode === null) void endTree(child.pid); },patience * 0.75);
        try { await super.close(); } finally { clearTimeout(end); }
    }
}

export function serverProcess(program: ServerProgram): Transport {
    if (process.platform !== "win32") return new GroupTransport(program);
    const {printed,...parameters} = program, transport = new TreeTransport({...parameters,stderr:"pipe"});
    transport.stderr?.on("data",(chunk: Buffer) => { printed(chunk.toString("utf8")); });
    return transport;
}
