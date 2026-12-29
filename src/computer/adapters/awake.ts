import { spawn, type ChildProcess } from "node:child_process";

/** Programs of each system that keep it awake for as long as they run. Each ends by itself when this process is gone: it reads until its input ends. */
const commands: Partial<Record<NodeJS.Platform,[string,...string[]]>> = {
    darwin:["/usr/bin/caffeinate","-i","/bin/cat"],
    linux:["systemd-inhibit","--what=idle","--who=CCC","--why=Another computer uses CCC","--mode=block","cat"],
    win32:["powershell.exe","-NoLogo","-NoProfile","-NonInteractive","-Command",
        "$k=Add-Type -PassThru -Name Power -Namespace Ccc -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint flags);';"
        // The system stays on, the screen may go off.
        + "[void]$k::SetThreadExecutionState([uint32]2147483649);[void][Console]::In.ReadToEnd()"],
};
/** Keeps this computer from going to sleep while somebody uses it from another one. The user can still send it to sleep. */
export function createAwake(command = commands[process.platform]) {
    let held: ChildProcess | undefined;
    return {
        set(on: boolean) {
            if (!on) { held?.stdin?.end(); held = undefined; return; }
            if (held || !command) return;
            const made = held = spawn(command[0],command.slice(1),{stdio:["pipe","ignore","ignore"],windowsHide:true});
            // A system without this program goes to sleep as always. The other computer says then that this one is away.
            made.on("error",() => undefined);
            made.stdin?.on("error",() => undefined);
            made.once("exit",() => { if (held === made) held = undefined; });
        },
        on:() => held !== undefined,
    };
}
