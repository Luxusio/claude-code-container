import type { RuntimeName } from "./container-runtime.js";

export interface EngineConnection {
    readonly runtime: RuntimeName;
    /** Where the engine is looked for, such as `unix:///var/run/docker.sock`. */
    readonly address: string | null;
    /** The virtual machine that Podman makes on macOS and Windows. */
    readonly machine: boolean;
    readonly platform: NodeJS.Platform;
    readonly wsl: boolean;
    /** The variable that chose the address, if one did. */
    readonly chosenBy: string | undefined;
}

/** The causes that have a remedy of their own on every surface. */
export type EngineCause = "forbidden" | "remote" | "colima";
/** Empty for an engine of this computer, which can also listen on a port. */
function remoteHost(address: string): string {
    if (!/^(?:tcp|ssh|https?):\/\//i.test(address) || !URL.canParse(address)) return "";
    const {host, hostname} = new URL(address);
    return /^(?:localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1\]|host\.docker\.internal)$/i.test(hostname) ? "" : host;
}
const refuses = (said: string) => /permission denied while trying to connect|dial unix [^\n]*: connect: permission denied|pipe\/[^\n]*access is denied/i.test(said);
/** What `ssh` says, and the one that Podman has built in. */
const refusesLogin = (said: string) => /permission denied \([\w,-]+\)|permission denied, please try again|too many authentication failures|ssh: unable to authenticate/i.test(said);
const unknownKey = (said: string) => /host key verification failed|knownhosts: key/i.test(said);
/** Colima has one folder for each profile. Older ones keep the socket of the usual profile above them. */
function colimaProfile(address: string) {
    const found = /\/(?:\.colima|\.config\/colima)\/(?:([^/]+)\/)?docker\.sock$/.exec(address);
    return found ? found[1] ?? "default" : undefined;
}
export function engineCause(said: string, {runtime, address, machine}: Pick<EngineConnection, "runtime" | "address" | "machine">): EngineCause | undefined {
    // First, because the other computer can be the one that refuses.
    if (!machine && remoteHost(address ?? "")) return "remote";
    if (runtime !== "docker") return undefined;
    return refuses(said) ? "forbidden" : colimaProfile(address ?? "") ? "colima" : undefined;
}

/** How the other computer is, as the rest of a sentence. */
function remoteTrouble(said: string, name: string): string {
    if (refuses(said)) return `refuses your user. Whoever looks after it can allow your user there to use ${name}.`;
    if (refusesLogin(said)) return "does not accept your SSH sign-in. Sign in there with ssh in a terminal, without a password: "
        + "your key has to be allowed there and, if it has a passphrase, be in the SSH agent (ssh-add).";
    if (unknownKey(said)) return "has an SSH key that this computer does not know, or another one than before. Connect with ssh in a terminal to see which. "
        + "If it changed, ask whoever looks after that computer before you accept it.";
    return `does not answer. Check that it is on, that you can reach it and that ${name} runs there.`;
}

const starts: Array<[RegExp, string]> = [
    [/\/\.rd\//, "Docker is set to use Rancher Desktop. Open it and wait until it is ready."],
    [/\/\.orbstack\//, "Docker is set to use OrbStack. Open it and wait until it is ready."],
    [/\/\.docker\/(?:desktop|run)\//, "Open Docker Desktop and wait until it says that the engine is running."],
    [/^unix:\/\/\/run\/user\/\d+\/docker\.sock$/, "Start the Docker of your own user with: systemctl --user start docker."],
];

/** Why the engine cannot be reached and what to do, where more is known than that it does not run. */
export function engineAdvice(said: string, engine: EngineConnection): string | undefined {
    const {runtime, platform} = engine, address = engine.address ?? "", name = runtime === "docker" ? "Docker" : "Podman", cause = engineCause(said, engine);
    if (cause === "forbidden") {
        return "Your user may not use Docker. " + (platform === "win32"
            ? "Add it to the group docker-users in Computer Management, then sign out of Windows and in again."
            : platform === "darwin" ? "Its socket belongs to whoever started Docker. Quit Docker Desktop or Colima there, and start it as your own user."
            : "On Linux, sudo usermod -aG docker \"$USER\" allows it from the next time you sign in. Whoever may use Docker can do on this computer what root can.");
    }
    if (engine.machine) return "Start the machine of Podman with: podman machine start.";
    if (cause === "remote") {
        const back = engine.chosenBy ? `Remove ${engine.chosenBy} from your environment`
            : runtime === "docker" ? "Run: docker context use default" : "Choose another one with: podman system connection default <name>";
        return `${name} is set to use the computer ${remoteHost(address)}${engine.chosenBy ? ` (${engine.chosenBy})` : ""}, which ${remoteTrouble(said, name)} ${back} to use another ${name}.`;
    }
    if (cause === "colima") {
        const profile = colimaProfile(address)!;
        return `Docker is set to use Colima. Start it with: colima start${profile === "default" ? "" : " " + (/^[\w.-]+$/.test(profile) ? profile : "<profile>")}.`;
    }
    if (runtime !== "docker") return undefined;
    const start = starts.find(([place]) => place.test(address))?.[1];
    if (start) return start;
    return platform === "linux" && engine.wsl
        ? "Open Docker Desktop on Windows, with the integration for this WSL distribution switched on in its settings. If Docker is installed inside of WSL, start it with: sudo service docker start."
        : undefined;
}

/** What to do if Docker cannot read the context that it is set to use. What it says then can quote the settings, so it is not repeated. */
export const unreadContextAdvice = (chosenByVariable: boolean) => "Docker cannot say which engine to use. Check it with: docker context inspect. "
    + (chosenByVariable ? "The variable DOCKER_CONTEXT chooses the context: correct or remove it." : "The usual one is chosen with: docker context use default.")
    + " Then run the same command again.";

/** What to do about a Docker context that no longer exists, from the words of `docker context inspect`. */
export function lostContextAdvice(said: string, chosenByVariable: boolean): string | undefined {
    const name = /context "([^"\x00-\x1f\x7f]{1,200})"(?:: context not found| is not found)/i.exec(said)?.[1];
    return name && `Docker is set to use the context "${name}", which does not exist any more. `
        + (chosenByVariable ? "Remove DOCKER_CONTEXT from your environment, or set it to one of: docker context ls."
            : "Go back to the usual one with: docker context use default. The others are shown by: docker context ls.");
}
