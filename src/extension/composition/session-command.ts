import type { SessionCommand } from "@ccc/extension-sdk";
import { isAbsolute } from "node:path";
import { executable } from "../../server/adapters/environments.js";
import { ServerError } from "../../server/adapters/errors.js";
import type { ExtensionService } from "../../server/presentation/services.js";
import { terminalEnvironment } from "../../terminal/adapters/shell.js";
import type { Hold } from "../../terminal/application/hold.js";
import type { Command } from "../../terminal/ports/host.js";

const valid = (argv: unknown): argv is string[] => Array.isArray(argv) && argv.length > 0 && argv.length <= 1000 && argv.every(a => typeof a === "string" && !a.includes("\0") && a.length <= 32000) && argv[0] !== "";
function checked<T extends SessionCommand>(value: T, name: string): T {
    const {argv,env} = value ?? {};
    if (!valid(argv) || (env !== undefined && (typeof env !== "object" || Object.entries(env).some(([k,v]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || typeof v !== "string" || v.includes("\0")))))
        throw new ServerError("invalid",name + "에서 올바른 실행 명령을 받지 못했습니다.");
    return value;
}

/** Turns a runtime or environment of an extension into one command of this computer. The session keeps that version. */
export async function extendedCommand(extensions: ExtensionService | undefined,
    request: {session: string; project: string; checkout: string; path: string; environment: string; runtime: string}, hold: Hold) {
    const {session,project,checkout,path} = request, place = {project,checkout,path}, signal = AbortSignal.timeout(30000);
    const missing = (id: string) => new ServerError("extension-missing",id + "을 제공하는 Extension이 꺼져 있습니다. 설정에서 켜거나 다른 항목을 선택하세요.");
    const runtime = request.runtime.includes("/") ? extensions?.get("runtimes",request.runtime) ?? (() => { throw missing(request.runtime); })() : undefined;
    const environment = request.environment.includes("/") ? extensions?.get("environments",request.environment) ?? (() => { throw missing(request.environment); })() : undefined;
    const inner = runtime ? checked(await runtime.command(place,signal),runtime.title) : {argv:["/bin/sh","-i"]};
    const outer: SessionCommand & {cleanup?: string[]} = environment ? checked(await environment.command(place,inner,signal),environment.title) : inner;
    if (outer.cleanup !== undefined && !valid(outer.cleanup)) throw new ServerError("invalid",environment!.title + "의 정리 명령이 올바르지 않습니다.");
    const env = {...terminalEnvironment(path),...outer.env};
    const file = (name: string) => isAbsolute(name) ? name : executable(name,env);
    const command: Command = {file:file(outer.argv[0]),args:outer.argv.slice(1),cwd:path,env,mode:"pty",
        ...(outer.cleanup ? {cleanup:{file:file(outer.cleanup[0]),args:outer.cleanup.slice(1)}} : {})};
    const holder = "session:" + session;
    hold.take({never:() => extensions!.release(holder)});
    for (const {extension} of [runtime,environment].filter(v => v !== undefined)) if (extension.revision) extensions!.hold(holder,extension.id,extension.revision);
    return {command,title:runtime?.title};
}
