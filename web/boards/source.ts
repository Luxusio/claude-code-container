import type { Progress } from "../../src/board/domain/index.js";
import type { WidgetEntry } from "../../src/dashboard/domain/index.js";
import type { App } from "../app/contract";
import { register } from "../app/errors";
import { load } from "../app/page";
import { createReading } from "../app/reading";
import { clipText } from "../app/text";
import type { Catalog } from "../dashboard/widgets";
import { isAdded, trackers } from "../integrations/model";

register("board",{beginning:{text:"연동 화면에서 이 이슈의 세션을 여는 중입니다. 열리면 여기에도 표시됩니다.",next:{label:"연동 열기",panel:"integrations"}},
    disabled:{text:"꺼져 있는 자동화입니다. 자동화 화면에서 켜세요.",next:{label:"자동화 열기",panel:"automation"}}});

export interface Issue { key: string; title: string; status: string; url: string; progress?: Progress }
export interface Setup { text: string; action?: {label: string; key?: string; run(): void} }
interface Listed { connection: string; more: boolean; issues: Issue[] }

/** The ID stays when the connection gets another name. On another computer only the name can tell which one is meant. */
export const connectionOf = <C extends {id: string; name: string}>(all: C[], {connection,connectionName}: {connection?: unknown; connectionName?: unknown}) =>
    all.find(c => c.id === connection) ?? all.find(c => c.name === connection) ?? all.find(c => c.name === connectionName);

/** The issues of one list and how the work on them goes. `home`: the document that `entry` is in. `draw` gets them again whenever something changed, or what is missing to read them. */
export function createIssues(app: App, entry: WidgetEntry, catalog: Catalog, problem: HTMLElement, draw: (now: Listed | {setup: Setup} | undefined) => void, home: string | undefined) {
    const settings = (entry.settings ?? {}) as {connection?: unknown; connectionName?: unknown; query?: unknown; label?: unknown};
    const id = typeof entry.automationId === "string" ? entry.automationId : undefined, rule = catalog.automations.find(a => a.id === id);
    const label = typeof settings.label === "string" && settings.label.trim() || "개발 시작";
    const blocked = !id ? "이 목록의 설정에서 시작할 자동화를 고르세요." : !rule ? "이 컴퓨터에 없는 자동화입니다. 목록의 설정에서 다시 고르세요."
        : rule.enabled ? "" : "꺼져 있는 자동화입니다. 자동화 화면에서 켜세요.";
    const reading = createReading(app), closed = new AbortController();
    let listed: Listed | undefined, now = new Map<string,Progress>(), disposed = false, readSeq = 0, drawnSeq = 0, seq = 0, latestProgressSeq = 0, sourceStartSeq = 0, sourceReadSeq = 0, sourceDrawnSeq = 0, followingReadSeq = 0, followingStale = false;
    const show = () => { if (!disposed && listed) draw({...listed,issues:listed.issues.map(i => ({...i,progress:now.get(i.key)}))}); };

    async function start(issue: Issue, again?: string) {
        if (disposed || !listed || !id) return;
        const {connection} = listed;
        if (again !== undefined && !await app.confirm({title:"다시 시작",text:issue.key + " 작업을 새로 시작합니다. 이전 세션과 변경은 그대로 둡니다.",action:"다시 시작",signal:closed.signal})) return;
        if (disposed || listed?.connection !== connection) return;
        try {
            // Pressing again after a lost answer finds the same run, because the server knows what was started for the issue.
            let before = readSeq;
            await following.during(async () => {
                const {value} = await app.change({about:issue.key,shown:() => !disposed,done:() => label + ": 시작했습니다.",
                    run:send => send<{progress: Progress}>("boardStart",{connection,key:issue.key,automation:id,...(again === undefined ? {} : {again})})});
                if (!disposed && listed?.connection === connection) {
                    now.set(issue.key,value.progress);
                    latestProgressSeq = ++seq;
                    followingStale = true;
                    show();
                }
                // Snapshot readSeq right before during()'s finally runs the post-boardStart refresh, so an earlier in-flight read cannot roll back optimistic state if that refresh fails.
                before = readSeq;
            });
            // If boardProgress returned the same JSON it already held, reading skips draw(); restore that authoritative snapshot over optimistic boardStart.
            const latest = !disposed && listed?.connection === connection && readSeq > before && drawnSeq < readSeq && followingReadSeq >= sourceStartSeq && followingReadSeq >= latestProgressSeq && following.failure() === undefined ? following.value() : undefined;
            if (latest) {
                followingStale = false;
                drawnSeq = readSeq;
                now = new Map(Object.entries(latest.progress));
                show();
            }
        } catch (error) { if (!disposed) app.failed(error,{check:() => following.refresh()}); }
    }
    function open({session,run,task,why}: Progress) {
        if (run && (why === "failed" || why === "asks" || !session)) app.open("automation",{run,...(rule ? {automation:rule.id} : {})});
        else if (task) app.open("tasks",{task});
        else if (session) app.select(session);
    }
    // Asking the service is slow and counted, so the progress is read by itself.
    const source = reading.reader<string,{setup: Setup} | Listed>({of:() => "issues",place:problem,events:["integration.changed"],every:300000,
        async read(_all,signal) {
            const {connections,locked,watches} = await trackers(app,signal), wanted = settings.connection, watch = watches.find(w => connections.some(c => c.id === w.connection));
            const at = wanted ? connectionOf(connections,settings) : connections.find(c => c.id === watch?.connection) ?? connections[0];
            const connect = {label:"연동 설정 열기",key:"setup-integrations",run:() => app.open("integrations")};
            const shut = !at && wanted ? connectionOf(locked,settings) : undefined;
            if (shut) {
                const pluginOff = isAdded(shut.kind);
                return {setup:{text:"‘" + clipText(shut.name,100) + "’ 연결" + (pluginOff ? "의 플러그인이 꺼져 있습니다. 설정의 플러그인에서 켜세요." : "에 저장한 토큰이 없습니다. 연동 설정에서 토큰을 입력하세요."),
                    action:pluginOff ? {label:"플러그인 설정",key:"setup-plugins",run:() => app.open("plugins")} : connect}};
            }
            if (!at) return {setup:{text:wanted ? "‘" + clipText(String(settings.connectionName ?? wanted),100) + "’ 연결이 이 컴퓨터에 없습니다. 연동 설정에서 연결하세요." : "연동 설정에서 이슈 서비스를 연결하세요.",action:connect}};
            const query = typeof settings.query === "string" && settings.query.trim() || (watches.find(w => w.connection === at.id)?.query ?? "");
            if (!query) return {setup:{text:"이 목록의 설정에서 이슈 조건을 입력하세요."}};
            const mySeq = ++seq;
            const result = await app.request<Listed>("boardIssues",{connection:at.id,query,...(entry.limit ? {limit:entry.limit} : {})},signal);
            if (!signal.aborted) {
                const myRead = ++sourceReadSeq;
                sourceStartSeq = mySeq;
                queueMicrotask(() => queueMicrotask(() => {
                    if (disposed || signal.aborted || myRead !== sourceReadSeq || sourceDrawnSeq >= myRead || source.failure() !== undefined) return;
                    const latest = source.value();
                    if (!latest || !("issues" in latest) || latest !== result) return;
                    sourceDrawnSeq = myRead;
                    if (listed?.connection === latest.connection && latestProgressSeq > sourceStartSeq) return;
                    const next = new Map(latest.issues.flatMap(i => i.progress ? [[i.key,i.progress] as const] : []));
                    const changed = next.size !== now.size || [...next].some(([k,v]) => JSON.stringify(now.get(k)) !== JSON.stringify(v));
                    if (!changed) {
                        if (followingStale && following.value() !== undefined && following.failure() === undefined) {
                            following.know({progress:Object.fromEntries(now)});
                            followingStale = false;
                        }
                        return;
                    }
                    listed = latest;
                    now = next;
                    if (following.value() !== undefined) {
                        if (following.failure() === undefined) {
                            following.know({progress:Object.fromEntries(now)});
                            followingStale = false;
                        } else followingStale = true;
                    }
                    show();
                }));
            }
            return result;
        },
        draw(found) {
            sourceDrawnSeq = sourceReadSeq;
            const prevListed = listed;
            listed = found && "issues" in found ? found : undefined;
            if (listed) {
                const stale = prevListed?.connection === listed.connection && latestProgressSeq > sourceStartSeq;
                if (stale) {
                    const prevKeys = new Set(prevListed.issues.map(i => i.key));
                    now = new Map(listed.issues.flatMap(i => {
                        const p = prevKeys.has(i.key) ? now.get(i.key) : i.progress;
                        return p ? [[i.key,p] as const] : [];
                    }));
                } else {
                    now = new Map(listed.issues.flatMap(i => i.progress ? [[i.key,i.progress] as const] : []));
                    if (following.value() !== undefined) {
                        if (following.failure() === undefined) {
                            following.know({progress:Object.fromEntries(now)});
                            followingStale = false;
                        } else followingStale = true;
                    }
                }
                show();
            } else {
                now = new Map();
                followingStale = false;
                draw(found && "setup" in found ? found : undefined);
            }
            reading.moved();
        }});
    const following = reading.reader({of:() => listed?.issues.length ? {connection:listed.connection,keys:listed.issues.map(i => i.key)} : undefined,place:problem,waiting:"",
        events:["board.changed","automation.run","task.changed","session.*","agent.*","inbox.changed"],every:60000,
        async read(of,signal) {
            const mySeq = ++seq;
            const result = await app.request<{progress: Record<string,Progress>}>("boardProgress",of,signal);
            if (!signal.aborted) {
                const myRead = ++readSeq;
                followingReadSeq = mySeq;
                if (mySeq >= sourceStartSeq && mySeq > latestProgressSeq) latestProgressSeq = mySeq;
                if (followingStale) {
                    queueMicrotask(() => queueMicrotask(() => {
                        if (disposed || signal.aborted || !followingStale || myRead !== readSeq || mySeq < sourceStartSeq || mySeq < latestProgressSeq || following.failure() !== undefined || listed?.connection !== of.connection) return;
                        const latest = following.value();
                        if (!latest) return;
                        followingStale = false;
                        drawnSeq = readSeq;
                        now = new Map(Object.entries(latest.progress));
                        show();
                    }));
                }
            }
            return result;
        },
        draw(found) {
            if (!found) return;
            if (followingReadSeq < sourceStartSeq || followingReadSeq < latestProgressSeq) {
                following.know({progress:Object.fromEntries(now)});
                return;
            }
            followingStale = false;
            drawnSeq = readSeq;
            now = new Map(Object.entries(found.progress));
            show();
        }});
    async function edit() {
        try {
            const {editBoard} = await load(() => import("./form"));
            if (!disposed) await editBoard(app,entry,home,closed.signal);
        } catch (error) { if (!disposed) app.failed(error); }
    }
    return {reading,label,blocked,start,open,refresh:source.refresh,edit,stop() { disposed = true; closed.abort(); }};
}
