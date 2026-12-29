// What stands in for the model behind Claude Code where a main conversation gives work to threads. Used by B7 and F8.
const ccc = "mcp__ccc_agent__";
export const reports = [];
/** What a model would do. A thread keeps a task for its work, and one of them needs a command that asks first. */
export function answers({text,results,request,use}) {
    const all = JSON.stringify(request.messages), known = results.join("\n");
    if (!all.includes("From the main conversation of this project")) {
        const [,title] = /맡겨: (.+)/.exec(text) ?? [];
        if (title) return [use(ccc + "thread_start",{title,task:"할 일: " + title,request_id:crypto.randomUUID()})];
        // "전해: title: words": looks for the thread first, then writes to it. CCC may refuse that.
        const [,to,words] = /전해: ([^:]+): (.+)/.exec(text) ?? [];
        if (to) return [use(ccc + "thread_list",{search:to})];
        const asked = all.lastIndexOf("전해: "), [,wanted,more] = asked < 0 ? [] : /전해: ([^:"]+): ([^"\\]+)/.exec(all.slice(asked)) ?? [];
        if (more && known.includes('"started_by"') || more && known.includes('"last_active"')) { const [,thread] = /"id":"([^"]+)","title":"[^"]*/.exec(known) ?? []; return thread ? [use(ccc + "thread_message",{thread,text:"할 일: " + more,message_id:crypto.randomUUID()})] : wanted + " 스레드가 없습니다."; }
        if (known.includes('"state":"asked"')) return "허락을 기다립니다.";
        if (known.includes('"state":"sent')) return "스레드에 전했습니다.";
        if (known.includes('"thread"')) return "스레드에 맡겼습니다. 끝나면 알려 드리겠습니다.";
        if (text.includes("CCC")) {
            // On a busy computer the answer of the user and the report of the thread come together.
            const news = all.slice(all.lastIndexOf("Messages delivered by CCC")), isAnswer = /The user (allowed|does not want)/.test(news), isReport = !isAnswer || /The thread \\*"[^"]*" \(id /.test(news);
            if (isReport) reports.push(text);
            return [isAnswer && "답을 들었습니다.",isReport && "보고를 받았습니다. 잘 끝났습니다."].filter(Boolean).join(" ");
        }
        return undefined;
    }
    // A thread that is open already gets its work beside the words that wake it.
    const given = all.lastIndexOf("할 일: "), isNew = given > all.lastIndexOf(ccc + "task_");
    const [,work] = /할 일: (.+)/.exec(text) ?? (isNew ? /할 일: ([^"\\]+)/.exec(all.slice(given)) : null) ?? [];
    if (work) return [use(ccc + "task_add",{title:work.split("\\n")[0],steps:["하기"]})];
    if (!known.includes('"revision"') && !known.includes("made-by-thread") && !results.length) return undefined;
    if (known.includes('"state":"done"')) return "다 했습니다.";
    if (all.includes("할 일: 파일 만들기") && !all.includes("made-by-thread")) return [use("Bash",{command:"touch made-by-thread",description:"파일 만들기"})];
    const findTask = /"id\\*":\\*"([0-9a-f-]{36})\\*".*?revision\\*":(\d+)/, task = findTask.exec(known) ?? findTask.exec(all);
    return task ? [use(ccc + "task_update",{id:task[1],revision:Number(task[2]),finished_steps:["s1"],state:"done",result:"고쳤습니다",evidence:["시험 12개 통과"]})] : undefined;
}
