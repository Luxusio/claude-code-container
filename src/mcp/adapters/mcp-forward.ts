import { existsSync, lstatSync, mkdirSync } from "fs";
import { homedir } from "os";
import { basename, dirname, join } from "path";
import { overwriteBelow, readBelow, UnsafeFile } from "@ccc/safe-files";
import { withCodexConfigLock } from "../../codex-config-lock.js";
import { pasteableArgument } from "../../typed-command.js";
import { getClaudeJsonFile, getCodexConfigFile } from "../../utils.js";
import { LIVE_WEB_VARIABLE } from "../domain/live-web.js";
import { longestDocument as longest, readClaudeDocument, textOf, withClaudeDocument, writeClaudeDocument } from "./claude-document.js";
import { hasClosedServers, isWholeCodexConfig } from "../domain/mcp-managed-toml.js";
import { readWithCopy, writeWithCopy } from "./kept-copy.js";
import type { McpConfigRegenerationPorts } from "../ports/mcp-forward.js";

/** Observe existence now; defer the native read to the application fallback. */
function readOptionalDocument(file: string): (() => string) | undefined {
    if (!existsSync(file)) return undefined;
    return () => textOf(file);
}

export function readHostMcpDocument(): (() => string) | undefined {
    return readOptionalDocument(join(homedir(), ".claude.json"));
}

const isLink = (file: string) => { try { return lstatSync(file).isSymbolicLink(); } catch { return false; } };
/** Nobody chose this at the moment, so the session starts without it. */
function leaveOut(file: string): void {
    console.warn(`[ccc] ${file} is a link, so CCC left it unchanged. Codex starts without the MCP servers that CCC adds. `
        + "Replace the link with an ordinary file, or delete it, then start again.");
}

function isPermissionError(error: unknown): boolean {
    return typeof error === "object"
        && error !== null
        && "code" in error
        && (error.code === "EACCES" || error.code === "EPERM");
}

function codexConfigAccessError(action: "create" | "read" | "write", file: string, error: unknown): Error {
    const reason = error instanceof Error ? error.message : String(error);
    const hint = isPermissionError(error)
        ? process.platform === "win32" ? ` Allow your account to change ${dirname(file)}, in the security settings of that folder.`
            : ` This usually means ${file} or one of its parent directories is owned by another user. Fix it with: sudo chown -R "$(id -un)" ${pasteableArgument(dirname(file))}`
        : "";
    return new Error(`Unable to ${action} Codex config at ${file}: ${reason}.${hint}`);
}

// A container with a network of its own says so to its first process. Only there the browser of the
// agent also gets a DevTools port, so that a person can watch and use the same page. On the host
// network other programs could reach that port. Codex does not pass the variable on, so read it there.
const START_CHROME_DEVTOOLS = `if tr '\\0' '\\n' < /proc/1/environ | grep -qx '${LIVE_WEB_VARIABLE}=1'; then set -- "$@" --chromeArg=--remote-debugging-port=0; fi; exec npx -y chrome-devtools-mcp "$@"`;

/** Into the file that is there, because its access list lets the containers of the profile read it. */
const intoCodexConfig = (file: string) => (text: string) => { overwriteBelow(dirname(file), basename(file), text, {mode: 0o600, flush: true}); };

export function createNativeMcpConfigPorts(): McpConfigRegenerationPorts<string, {file: string; existingText: string}> {
    return {
        resolveClaudeProfile: profile => getClaudeJsonFile(profile),
        withClaudeProfile: withClaudeDocument,
        readClaudeProfileDocument: file => existsSync(file) ? () => readClaudeDocument(file) : undefined,
        peekClaudeProfileDocument: readOptionalDocument,
        readHostMcpDocument: () => readHostMcpDocument(),
        createManagedMcpServers: () => ({
            chromeDevtools: {
                command: "mise",
                args: [
                    "--no-config", "exec", "node@24", "--", "sh", "-c", START_CHROME_DEVTOOLS, "chrome-devtools-mcp",
                    "--headless", "--isolated",
                    "--executablePath=/usr/bin/chromium",
                    "--chromeArg=--no-sandbox",
                    "--chromeArg=--disable-setuid-sandbox",
                    "--chromeArg=--disable-dev-shm-usage",
                ],
            },
            deviceLab: {
                command: "mise",
                args: ["--no-config", "exec", "node@24", "--", "node", "/opt/ccc/dist/device-lab-mcp/server.mjs"],
                env: { CCC_DEVICE_BROKER_AUTH_FILE: "/run/ccc-device-broker-auth/owner.json" },
            },
        }),
        skipped: (name, command) => {
            console.warn(command === undefined ? `[ccc] The entry of the MCP server ${name} is not one that CCC can read, so the session starts without it. `
                + "Its command and url have to be texts, and its args a list of texts. Correct or remove it, then start again." :
                `[ccc] The MCP server ${name} runs ${command}, a program for Windows. It is not available in the Linux container of CCC. `
                + "Register it with a command that Linux knows too, such as npx, to use it there.");
        },
        withCodexProfileLock: (profile, operation) => withCodexConfigLock(operation, profile),
        prepareCodexProfile: profile => {
            const codexConfigFile = getCodexConfigFile(profile);
            try { mkdirSync(dirname(codexConfigFile), {recursive: true}); }
            catch (error) { throw codexConfigAccessError("create", codexConfigFile, error); }
            // A container writes in this folder. Through a link of it CCC would read and change a file somewhere else.
            let existingText = "";
            try {
                existingText = readBelow(dirname(codexConfigFile), basename(codexConfigFile), longest).toString("utf-8");
                existingText = readWithCopy(codexConfigFile, longest, existingText, isWholeCodexConfig, intoCodexConfig(codexConfigFile));
            }
            catch (error) {
                if (error instanceof UnsafeFile && error.trouble === "link" && isLink(codexConfigFile)) { leaveOut(codexConfigFile); return undefined; }
                if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw codexConfigAccessError("read", codexConfigFile, error);
            }
            if (hasClosedServers(existingText)) console.warn(`[ccc] ${codexConfigFile} lists all MCP servers on one line (mcp_servers = { ... }), so CCC cannot add its own. `
                + "Codex starts without them. Write each server as its own table, [mcp_servers.name], to get them.");
            return {binding: {file: codexConfigFile, existingText}, existingText};
        },
        publishCodexProfile: ({file, existingText}, text) => {
            try { writeWithCopy(file, existingText, text, intoCodexConfig(file)); }
            catch (error) {
                if (error instanceof UnsafeFile && error.trouble === "link" && isLink(file)) leaveOut(file);
                else throw codexConfigAccessError("write", file, error);
            }
            return undefined;
        },
        publishClaudeProfile: (file, text) => {
            writeClaudeDocument(file, text);
            return undefined;
        },
    };
}
