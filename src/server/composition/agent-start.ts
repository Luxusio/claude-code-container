import { randomInt } from "node:crypto";
import { noted } from "../../failure/adapters/incidents.js";
import { claudeLink, codexLink, linkedCodex, localHooks } from "../../agent/adapters/claude-link.js";
import { attachedInContainer, attachmentFolder } from "../../talk/adapters/attachments.js";
import { agentEnvironment, containerAgent, hostUrl } from "../../agent/adapters/launch.js";
import { nativeArguments, type Prompt } from "../../agent/adapters/native.js";
import { longestAssigned } from "../../agent/domain/assignment.js";
import { maximumPrompt } from "../../agent/domain/message.js";
import { hasTools, runtimeFacts, type TalkRuntime } from "../../agent/domain/index.js";
import type { Provider } from "../../agent/domain/session.js";
import { accountEnvironment } from "../../credentials/domain/session-account.js";
import { linkedCodexVariable, preparedContainerVariable } from "../../environment/domain/environment.js";
import { askedVariable, errorsVariable } from "../../terminal/domain/asked.js";
import type { PreparedDocker } from "../../execution/adapters/docker.js";
import { requireHelper } from "../../system/adapters/helpers.js";
import { terminalEnvironment } from "../../terminal/adapters/shell.js";
import type { Origin } from "../../terminal/domain/index.js";
import type { SessionReferences } from "../../terminal/domain/session.js";
import type { Hold } from "../../terminal/application/hold.js";
import type { Command } from "../../terminal/ports/host.js";
import { preparedContainer } from "../adapters/containers.js";
import { ServerError } from "../adapters/errors.js";
import { startOf } from "../../tool/adapters/local.js";
import type { Program } from "../../tool/domain/index.js";
import type { AccountAssignment, AccountService, PluginService } from "../presentation/services.js";
import { checkTrustedByClaude } from "../adapters/claude-trust.js";
import { referencesOf, type Folders } from "./session-place.js";

export type FindContainer = (root: string, cwd: string, profile?: string) => PreparedDocker | Promise<PreparedDocker>;

export function profileId(value = process.env.CCC_PROFILE || "default") {
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(value)) throw new ServerError("invalid","Select an existing profile.");
    return value;
}
/** An agent on this computer uses its own login, so the profile that the server was started with does not count there. */
export const agentProfile = (profile: string | undefined, environment: string) =>
    profile === undefined && environment === "local" ? "default" : profileId(profile);

/** What `ccc` in this session uses must be what the session says. */
export function withProfile(env: Record<string,string>, profile: string) {
    // The user chose the profile of a session here, so those named for terminals do not count.
    const {CCC_PROFILE:_server, CCC_CLAUDE_ACCOUNTS:_claude, CCC_CODEX_ACCOUNTS:_codex, CCC_AGY_ACCOUNTS:_antigravity, ...rest} = env;
    return profile === "default" ? rest : {...rest,CCC_PROFILE:profile};
}

/** Every session of a folder shares its container, and `ccc` in a terminal accepts no container with further mounts. */
export const oneFolder = "Docker 세션은 연결한 폴더 하나만 쓸 수 있습니다. 이 컴퓨터에서 직접 실행하거나, "
    + "필요한 저장소가 바로 들어 있는 상위 폴더를 프로젝트에 연결하세요. 원본 저장소와 작업 사본이 섞인 상위 폴더는 쓸 수 없습니다.";

/** `ccc` would look for a container of the subfolder, which nobody can prepare. */
export function checkAgentFolder(root: string, cwd: string) {
    if (cwd === root) return;
    throw new ServerError("unsupported","Docker 에이전트는 연결한 폴더에서만 시작합니다. "
        + "하위 폴더에서 시작하려면 그 폴더를 프로젝트에 연결하고 컨테이너를 준비하세요.");
}

/** A CLI that reports no conversation opens the last one of the account.
 *  `fork`: opens a copy. As the documentation of both CLIs describes it; no real CLI was run to check it. */
function resumeArguments(provider: Provider, id: string, fork: boolean) {
    if (fork) return provider === "claude" ? ["--resume",id,"--fork-session"] : provider === "opencode" ? ["--session",id,"--fork"] : ["fork",id];
    if (!id && !runtimeFacts[provider].reportsConversation) return ["--continue"];
    return resuming[provider](id);
}
/** How each CLI opens one of its conversations, as its documentation or its own source says it. */
const resuming: Record<TalkRuntime,(id: string) => string[]> = {
    claude:id => ["--resume",id],
    codex:id => ["resume",id],
    gemini:id => ["--resume",id],
    antigravity:id => ["--conversation",id],
    opencode:id => ["--session",id],
};
/** A number as OpenCode makes them for its conversations: when it began, counted down so that the last one is first, and a random part. */
function openCodeId(at = Date.now()) {
    const time = (~(BigInt(at) * 0x1000n) & 0xffffffffffffn).toString(16).padStart(12,"0"), letters = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
    return "ses_" + time + Array.from({length:14},() => letters[randomInt(letters.length)]).join("");
}
/** CLIs that CCC opens only with a conversation they have. They exchange no messages with others. */
export type ToolRuntime = Exclude<TalkRuntime,Provider>;
export const isTool = (runtime: string): runtime is ToolRuntime => runtime === "gemini";
export async function toolCommand({entry,container}: Pick<AgentStartPorts,"entry" | "container">, runtime: ToolRuntime, id: string,
    {environment,profile,root,cwd}: {environment: string; profile: string; root: string; cwd: string}): Promise<Command> {
    const env = terminalEnvironment(cwd), words = resuming[runtime](id);
    if (environment === "local") {
        const {file,args} = await startOf(runtime,cwd);
        return {file,args:[...args,...words],cwd,mode:"pty",env};
    }
    checkAgentFolder(root,cwd);
    await requireHelper("session");
    const prepared = await agentContainer(cwd,profile,container);
    return {file:process.execPath,args:[...process.execArgv,entry,runtime,...words],cwd,mode:"pty",env:{...withProfile(env,profile),[preparedContainerVariable]:prepared}};
}

/** Agents in Docker join a container that already runs, like shells. Starting one may replace it and lose its files, so the user does that explicitly. */
export const agentContainer = async (cwd: string, profile: string, find: FindContainer = preparedContainer) =>
    (await find(cwd,cwd,profile === "default" ? undefined : profile)).containerId;
/** The first input as an argument that its CLI can only take for words. A list or a title may begin with a dash, which would name an option, and a single word can be the name of a command, like "doctor". */
function firstInput(provider: Provider, {text,mode,reports}: Prompt): string {
    // It works in a terminal only.
    const refused = provider === "opencode" && mode === "job";
    if (refused || text.includes("\0") || !text.trim() || text.length > maximumPrompt + (reports ? longestAssigned : 0))
        throw new ServerError("unsupported","This CLI cannot start with this input.");
    return /^(-|[\w-]+$)/.test(text.trimEnd()) ? "\n" + text : text;
}
/** Windows accepts so many characters for a program and all its arguments, with the end of the text. */
const longestWindowsCommand = 32766;
/** `ccc` passes the arguments on to Docker, in a command line that also names the container and its settings. */
const passedOn = 3000;
/** How long the arguments are for Windows, which gets them as one text: in quotes, and with a backslash before each quote and before the backslashes in front of one. */
export const windowsCommandLength = ({file,args}: Pick<Command,"file" | "args">) => [file,...args].reduce((sum,arg) =>
    sum + arg.length + 3 + [...arg.matchAll(/(\\*)("|$)/g)].reduce((more,[,slashes,quote]) => more + slashes.length + (quote ? 1 : 0),0),0);
/** Refuses what Windows would refuse without saying why. */
export function fitting(command: Command, inside: boolean, windows = process.platform === "win32"): Command {
    const over = windows ? windowsCommandLength(command) - (longestWindowsCommand - (inside ? passedOn : 0)) : 0;
    if (over > 0) throw new ServerError("unsupported",`Windows에서 시작하기에는 첫 지시가 ${over.toLocaleString("ko-KR")}자쯤 깁니다. 지시를 줄이거나, 긴 내용을 프로젝트의 파일에 적고 그 파일을 읽으라고 지시하세요.`);
    return command;
}

interface AgentCommand {
    environment: string;
    provider: Provider;
    cwd: string;
    profile: string;
    port: number;
    key: string;
    task?: string;
    prompt?: Prompt;
    resume?: string;
    /** Copies the conversation of `resume` instead of continuing it. */
    fork?: boolean;
    folders?: string[];
    /** Names of the plugin servers it can reach. */
    plugins?: readonly string[];
    /** Skills of plugins, as this CLI takes them. */
    skills?: readonly string[];
    main?: string;
    /** A folder of files that the user attached. */
    readable?: string;
    entry: string;
    account?: AccountAssignment;
    container?: string;
    /** What starts the CLI on this computer. */
    program?: Program;
    /** The number for a new conversation of an OpenCode that takes it from CCC. */
    begins?: string;
}
/** Turns the choice of environment and runtime into one command. The account was decided before. */
export function agentCommand(request: AgentCommand): Command {
    const {environment,provider,cwd,profile,port,key,task,resume,fork = false,folders = [],plugins = [],skills = [],main,readable,entry,account,container,program,begins} = request;
    if (main !== undefined && (environment !== "local" || provider !== "claude")) throw new ServerError("unsupported","The main agent runs as Claude on this computer.");
    const said = request.prompt && {...request.prompt,text:firstInput(provider,request.prompt)};
    // The window of OpenCode 2 chooses a model for words on its command line itself, and that was once another one than in the settings of the user. What its link says takes the model of the settings.
    const first = begins === undefined ? undefined : said?.text, prompt = first === undefined ? said : undefined;
    // Without its own server, OpenCode 2 works in one for all its windows, which knows nothing of this session.
    const conversation = [...(begins === undefined ? [] : ["--standalone"]),...(resume !== undefined ? resumeArguments(provider,resume,fork) : begins !== undefined ? resuming.opencode(begins) : [])];
    // A container sees only the folder it was created with.
    if (environment !== "local" && folders.length) throw new ServerError("unsupported",oneFolder);
    // A limit or a missing sign-in would otherwise look for minutes as if it worked. Nobody sees here that it tries again.
    const env = {...(provider === "claude" && prompt?.reads ? {CLAUDE_CODE_MAX_RETRIES:"3"} : {}),...terminalEnvironment(cwd)};
    const mode = task === undefined && prompt?.mode !== "job" ? "pty" as const : "pipe" as const;
    const errors: Record<string,string> = provider === "antigravity" && mode === "pipe" ? {[errorsVariable]:"1"} : {};
    const reaches = (given: Record<string,string>, inside?: string) => agentEnvironment(provider,port,key,given,{profile:inside,plugins,folders,opens:fork ? undefined : resume ?? begins,first,reports:said?.reports});
    if (environment === "local") {
        // A host CLI uses the host login. Silently ignoring a profile would use the wrong account.
        if (profile !== "default") throw new ServerError("unsupported","Agents on this computer use its own login. Select Docker for a CCC profile.");
        const url = hostUrl(port);
        const hooks = localHooks();
        if (!program) throw new Error("The program was not looked for.");
        const [,...args] = nativeArguments(provider,url,task,prompt,folders,{plugins,skills,main,readable,conversation,hooks});
        const {file,args:before} = program, direct = {file,args:[...before,...args]};
        return fitting({...(provider === "codex" && mode === "pty" ? linkedCodex(before[0] ?? file,args) : direct),cwd,mode,env:{...env,...hooks.env,...reaches(env),...errors}},false);
    }
    const command = containerAgent(entry,provider,port,profile,task,prompt,{plugins,skills,readable,conversation});
    const own = withProfile(env,profile);
    // A key of the host environment would silently replace the chosen account.
    const login = account ? {...Object.fromEntries(accountEnvironment(Object.entries(own))),...account.env} : own;
    const joined: Record<string,string> = container === undefined ? {} : {[preparedContainerVariable]:container};
    const linked: Record<string,string> = provider === "codex" && mode === "pty" ? {[linkedCodexVariable]:codexLink(profile)} : {};
    const asked: Record<string,string> = mode === "pipe" ? {[askedVariable]:"1"} : {};
    return fitting({...command,cwd,mode,env:{...login,...reaches(login,profile),...joined,...linked,...asked,...errors}},true);
}

interface AgentStartPorts {
    entry: string;
    container?: FindContainer;
    /** Read when an agent starts, because features are created later. */
    accounts?(): AccountService | undefined;
    plugins?(): PluginService | undefined;
    report?(error: unknown): void;
}
/** Who works where. The folders were resolved from their IDs before. */
interface AgentWork extends Folders {
    project: string;
    provider: Provider;
    environment: string;
    profile: string;
    parent?: string;
    origin: Origin;
    forkOf?: string;
    /** A connected account. Docker only. */
    account?: string;
    prompt?: Prompt;
    /** Has no terminal, so its CLI can ask nothing. */
    runs?: boolean;
    /** What the main agent is told. */
    main?: string;
    /** CCC can wake its CLI for a message, and hears how its turns end. Claude on this computer only. */
    linked?: boolean;
    /** False: no container was agreed on, so the ordinary `ccc` command finds or creates it. */
    joins?: boolean;
}
interface AgentIdentity {
    session: string;
    key: string;
    port: number;
    task?: string;
    /** The conversation to continue, and the session that had it. */
    resume?: string;
    resumeOf?: string;
    /** Opens a copy of the conversation in `resume`. */
    copy?: boolean;
    signIn?: boolean;
}
interface PreparedAgent {
    refs: SessionReferences;
    /** Takes an account and builds the command. */
    begin(identity: AgentIdentity, hold: Hold): Promise<Command>;
}

/** The common way to every agent, in a terminal or as a job. Refuses before anything is registered or reserved. The caller opens the process. */
export async function prepareAgent(ports: AgentStartPorts, work: AgentWork): Promise<PreparedAgent> {
    const {provider,environment,profile,checkout,cwd,others,forkOf,prompt,runs = prompt?.mode === "job",main,joins = true} = work;
    const docker = environment === "docker";
    if (work.account && !docker) throw new ServerError("unsupported","Agents on this computer use its own login. Select Docker to choose an account.");
    if (prompt) firstInput(provider,prompt);
    if (runs && !docker && provider === "claude" && main === undefined) checkTrustedByClaude(cwd);
    if (provider === "claude" || provider === "codex") await requireHelper("link");
    if (docker) {
        checkAgentFolder(checkout.path,cwd);
        // Agents in Docker are started by the installed `ccc` command.
        await requireHelper("session");
    }
    // `ccc` would pull an image, create a container or replace a stopped one, which is the user's decision.
    const prepared = docker && joins ? await agentContainer(cwd,profile,ports.container) : undefined;
    const program = docker ? undefined : await startOf(provider,cwd);
    const isNewer = provider === "opencode" && Number(program?.version?.split(".")[0]) >= 2;
    // Its version 1 copies a conversation when it starts, version 2 only in its own window.
    if (isNewer && forkOf !== undefined) throw new ServerError("unsupported","이 버전의 OpenCode는 대화를 복사해 새 세션으로 열지 못합니다. 그 세션의 터미널에서 /fork를 쓰세요.");
    // An agent works without its plugins, for example if nobody can read which ones are on. The plugin page tells why.
    let plugins: string[] = [];
    try { if (main === undefined && hasTools(provider)) plugins = ports.plugins?.()?.names(work.project) ?? []; }
    catch (error) { noted("Plugins are left out of a session",error); }
    const refs = referencesOf(work,{...work,runtime:provider});

    async function begin({session,key,port,task,resume,resumeOf = forkOf,copy = forkOf !== undefined,signIn}: AgentIdentity, hold: Hold): Promise<Command> {
        const accounts = ports.accounts?.();
        // Its accounts are those that the user signed in to in OpenCode itself.
        const account = docker && provider !== "opencode" ? await accounts?.assign({session,profile,runtime:provider,account:work.account,resumeOf,signIn}) : undefined;
        if (account) hold.take({never:() => account.failed()});
        // Until its CLI reports, the new session shows the conversation it was opened with. A copy is another conversation.
        if (resume && !copy) accounts?.conversation?.(session,resume,{runtime:provider,...(docker ? {profile} : {})});
        const skills = provider !== "claude" && provider !== "codex" || main !== undefined ? [] : await ports.plugins?.()?.skills(work.project,session,{provider,environment:docker ? "docker" : "local",profile}) ?? [];
        if (skills.length) hold.take({never:() => ports.plugins?.()?.release(session)});
        return agentCommand({environment,provider,cwd,profile,port,key,task,prompt,resume,fork:copy,
            folders:others.map(o => o.cwd),plugins,main,
            ...(provider === "claude" && main === undefined ? {readable:docker ? attachedInContainer : attachmentFolder(work.project)} : {}),
            // The link waits for what CCC has to say, and a run without a terminal would not end before that.
            skills:provider === "claude" && task === undefined && prompt?.mode !== "job" ? [...skills,claudeLink(docker ? profile : undefined)] : skills,
            entry:ports.entry,account,container:prepared,program,...(isNewer ? {begins:openCodeId()} : {})});
    }
    return {refs,begin};
}
