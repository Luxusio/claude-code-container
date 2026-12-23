import type { App, Send } from "../app/contract";
import { failure } from "../app/failure";
import { field, form, input, textarea } from "../ui";
import type { TaskRow } from "./words";

/** One step in each line. A line that stays the same is the same step. */
export const lines = (text: string) => text.split("\n").map(line => line.trim()).filter(Boolean);

/** What the user does with one task. `during` belongs to the reader that shows it. */
export function taskActions(app: App, {during,refresh}: {during<R>(run: () => Promise<R>): Promise<R>; refresh(): Promise<boolean>}) {
    const about = (t: TaskRow) => "작업 ‘" + t.title + "’", at = (t: TaskRow) => ({project:t.project,id:t.id,revision:t.revision});
    async function run(t: TaskRow, done: string, change: (send: Send) => Promise<unknown>) {
        try { await app.change({about:about(t),of:{project:t.project},done:() => done,run:send => during(() => change(send))}); return true; }
        catch (error) { app.failed(error,{check:refresh}); return false; }
    }
    return {
        change:(t: TaskRow, wanted: object, done: string) => run(t,done,send => send("taskChange",{...at(t),...wanted})),
        give:(t: TaskRow) => run(t,"세션에 맡겼습니다.",send => send("taskGive",at(t))),
        async remove(t: TaskRow) {
            return await app.confirm({title:"작업을 삭제할까요?",text:"‘" + t.title + "’과 그 기록을 삭제합니다. 세션과 파일은 그대로 있습니다. 되돌릴 수 없습니다.",action:"삭제",danger:true})
                && run(t,"삭제했습니다.",send => send("taskRemove",at(t)));
        },
        async edit(t: TaskRow) {
            const title = input({value:t.title,max:200}), steps = textarea({value:t.steps.map(s => s.title).join("\n"),rows:6});
            title.required = true;
            await form({title:"작업 수정",action:"저장",body:[field("제목",title).root,field("단계",steps,{hint:"한 줄에 하나씩 적습니다."}).root],failed:error => failure(app,error),async submit() {
                const left = [...t.steps], wanted = lines(steps.value).map(line => {
                    const at = left.findIndex(s => s.title === line), same = at < 0 ? undefined : left.splice(at,1)[0];
                    return same ? {id:same.id,title:line,done:same.done} : {title:line};
                });
                await app.change({about:about(t),of:{project:t.project},done:() => "저장했습니다.",run:send => during(() => send("taskChange",{...at(t),title:title.value,steps:wanted}))});
            }});
        },
    };
}
