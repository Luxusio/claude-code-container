import { release as systemRelease } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { ServerError } from "../../server/adapters/errors.js";
import { nobodyCanTell } from "../../server/application/operations.js";
import { action, here, reading, type FeatureFactory } from "../../server/presentation/feature.js";
import { mayHaveHappened, TerminalError } from "../../terminal/domain/session.js";
import { currentEntry, installation, readiness, serverProcess } from "../adapters/installation.js";
import { loginItem } from "../adapters/login-item.js";
import { createUpdate } from "../application/update.js";
import type { Held, LiveSession } from "../domain/update.js";
import type { HeldSessions, LoginItem, UpdatePorts } from "../ports/system.js";

const notice = "system-update";
const messages: Record<Held,string> = {
    broken:"설치된 CCC가 시작되지 않습니다. CCC를 다시 설치한 뒤 시도하세요. 지금 서버는 계속 실행됩니다.",
    "state-newer":"설치된 CCC보다 새로운 버전이 저장한 데이터가 있어 바꾸면 서버가 시작되지 않습니다. 더 새로운 CCC를 설치하세요. 지금 서버는 계속 실행됩니다.",
    "state-unreadable":"CCC가 저장한 데이터를 읽을 수 없어 바꾸면 서버가 시작되지 않습니다. ~/.ccc/server의 파일을 확인하세요. 지금 서버는 계속 실행됩니다.",
    sessions:"새 버전은 실행 중인 세션에 다시 연결할 수 없습니다. 아래 세션을 끝낸 뒤 다시 시도하세요.",
    "owner-silent":"터미널을 관리하는 프로세스가 응답하지 않아 세션을 유지할 수 있는지 확인하지 못했습니다. 잠시 뒤 다시 시도하세요.",
};
const unnamed = "새 버전은 터미널을 관리하는 프로세스에 연결할 수 없습니다. 실행 중인 세션을 모두 끝낸 뒤 다시 시도하세요.";
/** The Inbox shows only text, so the sessions are named in it. */
function named(sessions: LiveSession[]) {
    const shown = sessions.slice(0,20).map(s => "- " + s.projectName + " · " + s.title);
    return shown.concat(sessions.length > shown.length ? ["- 외 " + (sessions.length - shown.length) + "개"] : []).map(line => "\n" + line).join("");
}
const terminal = (error: unknown, code: string) => error instanceof TerminalError && error.code === code;

export interface SystemOptions { login?: LoginItem; ready?: UpdatePorts["ready"]; every?: number }
export const systemFeature = (options: SystemOptions = {}): FeatureFactory => context => {
    const {projects,owner,sessions:listed,events,operations,services,server,report} = context;
    const {entry} = server;
    const login = options.login ?? loginItem(entry);
    const running = installation(entry) ?? {version:server.release,stamp:""};

    /** An Inbox that is full or cannot be read must neither end the server nor hide the update from the page. */
    const inform = (tell: () => void) => { try { tell(); } catch (error) { report(error); } };

    async function ownerFacts() {
        try {
            const {release,protocol} = await owner.call("hello",{});
            return {release,protocol};
        } catch (error) {
            if (terminal(error,"owner-absent")) return "absent" as const;
            if (terminal(error,"closing")) throw error;
            return terminal(error,"owner-incompatible") || terminal(error,"restart-needed") ? "incompatible" as const : "silent" as const;
        }
    }
    async function held(): Promise<HeldSessions | undefined> {
        let ended = 0, known = true;
        const lists = await Promise.all(projects.list(true).map(async project => {
            // Without an owner there are no sessions. Any other failure says nothing about them.
            const {sessions} = await owner.call("list",{project:project.id}).catch(error => {
                if (terminal(error,"closing")) throw error;
                known &&= terminal(error,"owner-absent");
                return {sessions:[]};
            });
            ended += sessions.filter(s => s.state === "exited").length;
            const names = listed.names(project.id);
            return sessions.filter(s => s.state === "running").map(s => ({id:s.id,project:project.id,projectName:project.name,title:names.get(s.id) ?? s.title}));
        }));
        return known ? {live:lists.flat(),ended} : undefined;
    }
    const loginState = async () => login ? await login.state().catch(() => "unknown" as const) : "unsupported" as const;
    const update = createUpdate({
        installed:() => installation(currentEntry(entry)),
        ready:options.ready ?? (() => readiness(serverProcess(currentEntry(entry)))),
        owner:ownerFacts,
        sessions:held,
        async retireOwner() {
            try { await owner.call("retire",{}); }
            catch (error) {
                if (terminal(error,"owner-absent")) return true;
                if (!mayHaveHappened(error)) return false; // busy, or an owner that does not know this request
            }
            for (let waited = 0; waited < 10000; waited += 100) {
                if (await ownerFacts() === "absent") return true;
                await delay(100);
            }
            return false;
        },
        // The page gets its answer first.
        replace:() => void setTimeout(server.replace,300),
        held:(reason,sessions) => new ServerError("held",reason === "sessions" && !sessions.length ? unnamed : messages[reason],{reason,sessions}),
        found({version}) {
            events.publish({type:"system.update",data:{version}});
            inform(() => services.inbox?.raise({key:notice,kind:"question",title:"CCC " + version + "이(가) 설치되었습니다",
                text:"서버를 다시 시작하면 새 버전을 씁니다. 실행 중인 세션은 계속됩니다. 실행 중인 세션이 없으면 끝난 세션의 화면 기록은 지워질 수 있습니다.",choices:[{id:"restart",label:"다시 시작"}],source:{feature:"system",id:version}}));
        },
        withdrawn() {
            events.publish({type:"system.update"});
            inform(() => services.inbox?.close(notice));
        },
    },running);
    let timer: ReturnType<typeof setInterval> | undefined;

    return {
        actions:{
            systemState:reading(z.strictObject({}),async () => {
                update.look();
                const pending = update.pending();
                const [facts,holds,start] = await Promise.all([ownerFacts(),held(),loginState()]);
                // It still runs for a moment, but nobody has to decide about it any more.
                const live = holds?.live.filter(s => !listed.isClosed(s.project,s.id)) ?? [];
                // An owner that greets but does not list its sessions leaves the page as much in the dark as a silent one.
                const owner = typeof facts === "string" ? {state:facts} : holds ? {state:"running" as const,...facts} : {state:"silent" as const};
                return {id:server.id,release:running.version,startedAt:server.startedAt,now:Date.now(),pid:process.pid,node:process.versions.node,
                    system:process.platform + " " + systemRelease(),owner,sessions:live,ended:holds?.ended ?? 0,
                    ...(pending ? {update:{version:pending.version}} : {}),login:start};
            }),
            /** The same request ID answers the same way, also from the next server. */
            systemRestart:action(z.strictObject({requestId:z.uuid()}),({requestId}) =>
                operations.run(requestId,"systemRestart",async () => { await update.restart(); return {id:server.id}; },nobodyCanTell)),
            systemStop:here(action(z.strictObject({}),() => { setTimeout(server.end,300); })),
            systemLogin:action(z.strictObject({on:z.boolean()}),async ({on}) => {
                if (!login) throw new ServerError("unsupported","이 운영체제에서는 아직 지원하지 않습니다.");
                await login.set(on);
                return {login:await loginState()};
            }),
        },
        start() {
            // Reaching this point means that an earlier update has been applied.
            inform(() => services.inbox?.close(notice));
            services.inbox?.onAnswer("system",async ({choice}) => {
                if (choice !== "restart" || !update.pending()) return;
                try { await update.restart(); }
                catch (error) {
                    if (!(error instanceof ServerError)) throw error;
                    services.inbox?.raise({key:notice,kind:"question",title:"CCC를 아직 바꿀 수 없습니다",text:error.message + named((error.details as {sessions?: LiveSession[]} | undefined)?.sessions ?? []),
                        choices:[{id:"restart",label:"다시 시도"}],source:{feature:"system",id:"held"}});
                }
            });
            void login?.renew?.().catch(report);
            timer = setInterval(update.look,options.every ?? 5000);
            timer.unref();
        },
        stop() { clearInterval(timer); },
    };
};
export const createSystemFeature = systemFeature();
