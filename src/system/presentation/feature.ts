import { release as systemRelease } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { ServerError } from "../../server/adapters/errors.js";
import { action, type FeatureFactory } from "../../server/presentation/feature.js";
import { TerminalError } from "../../terminal/domain/session.js";
import { installation, readiness, serverProcess } from "../adapters/installation.js";
import { loginItem } from "../adapters/login-item.js";
import { createUpdate } from "../application/update.js";
import type { Held, LiveSession } from "../domain/update.js";
import type { LoginItem, UpdatePorts } from "../ports/system.js";

const notice = "system-update";
const messages: Record<Held,string> = {
    broken:"설치된 CCC가 시작되지 않습니다. CCC를 다시 설치한 뒤 시도하세요. 지금 서버는 계속 실행됩니다.",
    sessions:"새 버전은 실행 중인 세션에 다시 연결할 수 없습니다. 아래 세션을 끝낸 뒤 다시 시도하세요.",
    "owner-silent":"터미널을 관리하는 프로세스가 응답하지 않아 세션을 유지할 수 있는지 확인하지 못했습니다. 잠시 뒤 다시 시도하세요.",
};
const terminal = (error: unknown, code: string) => error instanceof TerminalError && error.code === code;

export interface SystemOptions { login?: LoginItem; ready?: UpdatePorts["ready"]; every?: number }
export const systemFeature = (options: SystemOptions = {}): FeatureFactory => context => {
    const {projects,owner,events,operations,services,server} = context;
    const {entry} = server;
    const login = options.login ?? loginItem(entry);
    const running = installation(entry) ?? {version:server.release,stamp:""};

    async function ownerFacts() {
        try {
            const {release,protocol} = await owner.call("hello",{});
            return {release,protocol};
        } catch (error) {
            if (terminal(error,"owner-absent")) return "absent" as const;
            if (terminal(error,"closing")) throw error;
            return "silent" as const;
        }
    }
    async function live(): Promise<LiveSession[]> {
        const lists = await Promise.all(projects.list(true).map(async project => {
            // Without an owner nothing can be lost by replacing it. A silent one is reported by ownerFacts.
            const {sessions} = await owner.call("list",{project:project.id}).catch(error => {
                if (terminal(error,"closing")) throw error;
                return {sessions:[]};
            });
            return sessions.filter(s => s.state === "running").map(s => ({id:s.id,project:project.id,projectName:project.name,title:s.title}));
        }));
        return lists.flat();
    }
    const update = createUpdate({
        installed:() => installation(entry),
        ready:options.ready ?? (() => readiness(serverProcess(entry))),
        owner:ownerFacts,
        live,
        async retireOwner() {
            try { await owner.call("retire",{}); }
            catch (error) {
                if (terminal(error,"owner-absent")) return true;
                if (!terminal(error,"unconfirmed")) return false; // busy, or an owner that does not know this request
            }
            for (let waited = 0; waited < 10000; waited += 100) {
                if (await ownerFacts() === "absent") return true;
                await delay(100);
            }
            return false;
        },
        // The page gets its answer first.
        replace:() => void setTimeout(server.replace,300),
        held:(reason,sessions) => new ServerError("held",messages[reason],{reason,sessions}),
        found({version}) {
            events.publish({type:"system.update",data:{version}});
            services.inbox?.raise({key:notice,kind:"question",title:"CCC " + version + "이(가) 설치되었습니다",
                text:"서버를 다시 시작하면 새 버전을 씁니다. 실행 중인 세션은 계속됩니다.",choices:[{id:"restart",label:"다시 시작"}],source:{feature:"system",id:version}});
        },
    },running);
    let timer: ReturnType<typeof setInterval> | undefined;

    return {
        actions:{
            systemState:action(z.strictObject({}),async () => {
                update.look();
                const pending = update.pending();
                const [facts,sessions,start] = await Promise.all([ownerFacts(),live(),login ? login.state().catch(() => "unknown" as const) : "unsupported" as const]);
                return {id:server.id,release:running.version,startedAt:server.startedAt,now:Date.now(),pid:process.pid,node:process.versions.node,
                    system:process.platform + " " + systemRelease(),owner:typeof facts === "string" ? {state:facts} : {state:"running",...facts},sessions,
                    ...(pending ? {update:{version:pending.version}} : {}),login:start};
            }),
            /** The same request ID answers the same way, also from the next server. */
            systemRestart:action(z.strictObject({requestId:z.uuid()}),({requestId}) =>
                operations.run(requestId,"systemRestart",async () => { await update.restart(); return {id:server.id}; })),
            systemStop:action(z.strictObject({}),() => { setTimeout(server.end,300); }),
            systemLogin:action(z.strictObject({on:z.boolean()}),async ({on}) => {
                if (!login) throw new ServerError("unsupported","이 운영체제에서는 아직 지원하지 않습니다.");
                await login.set(on);
                return {login:await login.state()};
            }),
        },
        start() {
            // Reaching this point means that an earlier update has been applied.
            services.inbox?.close(notice);
            services.inbox?.onAnswer("system",async ({choice}) => {
                if (choice !== "restart" || !update.pending()) return;
                try { await update.restart(); }
                catch (error) {
                    if (!(error instanceof ServerError)) throw error;
                    services.inbox?.raise({key:notice,kind:"question",title:"CCC를 아직 바꿀 수 없습니다",text:error.message,
                        choices:[{id:"restart",label:"다시 시도"}],source:{feature:"system",id:"held"}});
                }
            });
            timer = setInterval(update.look,options.every ?? 5000);
            timer.unref();
        },
        stop() { clearInterval(timer); },
    };
};
export const createSystemFeature = systemFeature();
