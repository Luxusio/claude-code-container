import { limits } from "../../src/task/domain/index.js";
import { RequestError, type App, type Send } from "../app/contract";
import { failure } from "../app/failure";
import { withParticle } from "../app/particle";
import { clipText } from "../app/text";
import { field, form, input, textarea } from "../ui";
import type { TaskRow } from "./words";

/** One step in each line. A line that stays the same is the same step. */
export const lines = (text: string) => text.split("\n").map(line => line.trim()).filter(Boolean);
/** The field itself says what is wrong. */
const said = new Error("The field says it.");
/** Title field shared by task creation and edit dialogs, rejecting whitespace-only titles. */
export function titleField(control: HTMLInputElement) {
    const shown = field("제목",control);
    control.setAttribute("aria-required","true");
    control.addEventListener("input",() => shown.error());
    return {root:shown.root,
        read() {
            const text = control.value.trim();
            if (!text) { shown.error("제목을 입력하세요."); control.focus(); throw said; }
            return text;
        }};
}
/** The steps of a task, for the dialogs that write them. */
export function stepsField(control: HTMLTextAreaElement, hint: string) {
    const shown = field("단계",control,{hint});
    control.addEventListener("input",() => shown.error());
    return {root:shown.root,
        read() {
            const all = lines(control.value), long = all.find(line => line.length > limits.title);
            if (all.length > limits.steps) shown.error(`단계는 ${limits.steps}개까지 적을 수 있습니다. 지금은 ${all.length}개입니다.`);
            else if (long) shown.error(`한 단계는 ${limits.title}자까지 적을 수 있습니다: ` + clipText(long,40) + "…");
            else return all;
            control.focus();
            throw said;
        },
        failed:(app: App, error: unknown, why?: string) => error === said ? undefined : failure(app,error,{why})};
}

/** What the user does with one task. `during` belongs to the reader that shows it. */
export function taskActions(app: App, {during,refresh}: {during<R>(run: () => Promise<R>): Promise<R>; refresh(): Promise<boolean>},
    /** Whether this task is still what the user looks at. The page cannot tell, because the place of a task is not its project. */
    shown: (t: TaskRow) => boolean = () => true) {
    const about = (t: TaskRow) => "작업 ‘" + t.title + "’", at = (t: TaskRow) => ({project:t.project,id:t.id,revision:t.revision});
    async function run<R>(t: TaskRow, done: string, change: (send: Send) => Promise<R>) {
        try {
            const {value,told} = await app.change<R>({about:about(t),of:{project:t.project},shown:() => shown(t),done:() => done,run:send => during(() => change(send))});
            return {ok:true as const,shown:!told,value};
        }
        catch (error) { app.failed(error,{check:refresh}); return {ok:false as const,shown:false,value:undefined}; }
    }
    return {
        change:async (t: TaskRow, wanted: object, done: string) => {
            const result = await run<{task?: TaskRow}>(t,done,send => send("taskChange",{...at(t),...wanted}));
            return result.ok ? result.value?.task ?? true : false;
        },
        give:async (t: TaskRow) => {
            const result = await run<{task?: TaskRow}>(t,"세션에 맡겼습니다.",send => send("taskGive",at(t)));
            return result.ok ? result.value?.task ?? true : false;
        },
        async remove(first: TaskRow, {back,signal,enqueue}: {back?: HTMLElement; signal?: AbortSignal; enqueue?: (work: (latest: TaskRow) => Promise<"shown" | "left" | false>) => Promise<"shown" | "left" | false>} = {}): Promise<"shown" | "left" | false> {
            if (back?.isConnected && back.checkVisibility?.() !== false) back.focus({preventScroll:true});
            if (!await app.confirm({title:"작업을 삭제할까요?",text:withParticle(first.title,"과","와","‘" + first.title + "’") + " 그 기록을 삭제합니다. 세션과 파일은 그대로 있습니다. 되돌릴 수 없습니다.",action:"삭제",danger:true,signal})) return false;
            const exec = async (t: TaskRow): Promise<"shown" | "left" | false> => {
                const result = await run(t,"삭제했습니다.",send => send("taskRemove",at(t)));
                return result.ok ? (result.shown ? "shown" : "left") : false;
            };
            return enqueue ? enqueue(exec) : exec(first);
        },
        async edit(first: TaskRow, {back,signal,enqueue,onSaved}: {back?: HTMLElement; signal?: AbortSignal; enqueue?: <R>(work: (latest?: TaskRow) => Promise<R>, base: TaskRow) => Promise<R | undefined>; onSaved?: (baseRevision: number, saved: TaskRow | boolean) => void} = {}) {
            let t = first, merged: string | undefined;
            const title = input({value:t.title,max:limits.title}), shownTitle = titleField(title), steps = textarea({value:t.steps.map(s => s.title).join("\n"),rows:6}), shown = stepsField(steps,"한 줄에 하나씩 적습니다.");
            /** The agent reports while the user writes. What they wrote stays, and what is new since then comes to it. */
            async function takeOver() {
                const {task} = await app.request<{task?: TaskRow}>("taskRead",{project:t.project,id:t.id},signal);
                if (signal?.aborted) return;
                if (!task) throw new RequestError("not-found","이 작업은 그 사이 삭제되었습니다.",undefined,{kind:"state"});
                const before = new Map<string,number>(), there = lines(steps.value), userAdded = new Map<string,number>();
                for (const s of t.steps) before.set(s.title,(before.get(s.title) ?? 0) + 1);
                const leftBefore = new Map(before);
                for (const line of there) {
                    const n = leftBefore.get(line) ?? 0;
                    if (n > 0) leftBefore.set(line,n - 1);
                    else userAdded.set(line,(userAdded.get(line) ?? 0) + 1);
                }
                const added: string[] = [];
                for (const s of task.steps) {
                    const prev = before.get(s.title) ?? 0;
                    if (prev > 0) { before.set(s.title,prev - 1); continue; }
                    const own = userAdded.get(s.title) ?? 0;
                    if (own > 0) { userAdded.set(s.title,own - 1); continue; }
                    added.push(s.title);
                }
                if (title.value === t.title) title.value = task.title;
                if (added.length) steps.value = [...there,...added].join("\n");
                t = task;
            }
            const canRebase = (base: TaskRow, cur: TaskRow) => cur.revision > base.revision
                && cur.title === base.title
                && cur.steps.length === base.steps.length
                && cur.steps.every((s,i) => s.id === base.steps[i].id && s.title === base.steps[i].title);
            await form({title:"작업 수정",about:t.id,action:"저장",back,signal,body:[shownTitle.root,shown.root],failed:error => shown.failed(app,error,merged),async submit() {
                merged = undefined;
                const nextTitle = shownTitle.read(), stepLines = shown.read();
                let saved = false;
                const sendEdit = async (latest?: TaskRow) => {
                    if (signal?.aborted) return;
                    if (latest && canRebase(t,latest)) t = latest;
                    const left = [...t.steps], wanted = stepLines.map(line => {
                        const at = left.findIndex(s => s.title === line), same = at < 0 ? undefined : left.splice(at,1)[0];
                        return same ? {id:same.id,title:line,done:same.done} : {title:line};
                    });
                    const {value} = await app.change<{task?: TaskRow}>({about:about(t),of:{project:t.project},shown:() => true,done:() => "저장했습니다.",run:send => during(() => send("taskChange",{...at(t),title:nextTitle,steps:wanted}))});
                    saved = true;
                    onSaved?.(t.revision,value?.task ?? true);
                };
                try {
                    // The dialog is in front, so it says what went wrong.
                    await (enqueue ? enqueue(sendEdit,t) : sendEdit());
                }
                catch (error) {
                    if (signal?.aborted) throw error;
                    if (!(error instanceof RequestError) || error.code !== "changed") throw error;
                    await takeOver();
                    if (signal?.aborted) throw error;
                    merged = "그 사이 작업이 바뀌어 새 내용을 합쳤습니다. 쓰던 글은 그대로입니다. 확인하고 다시 저장하세요.";
                    throw error;
                }
                if (!saved) throw signal?.reason ?? new RequestError("aborted","The edit was aborted.");
            }});
        },
    };
}
