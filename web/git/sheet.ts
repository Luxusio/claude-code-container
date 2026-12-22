import type { FileChange, Outcome, Preview, Request } from "../../src/git/domain/model";
import { button, el } from "./dom";

const idNames: Record<string,string> = {head:"현재 커밋",branch:"브랜치",index:"스테이징한 내용",remote:"원격 브랜치",target:"대상 커밋",source:"가져올 커밋",onto:"새 기준",from:"시작 커밋",sessions:"실행 중인 세션",
    files:"작업 파일",operation:"진행 중인 작업",stamp:"작업 파일",ignored:"무시되는 파일, 태그 또는 위치를 모르는 세션",
    name:"이름",path:"폴더 위치",address:"원격 주소",
    stash:"stash",patch:"파일 내용",merging:"병합 상태",locked:"잠금",alias:"다른 이름",worktree:"작업 사본"};
export const nameOf = (id: string) => idNames[id] ?? "선택한 파일";
interface Details { differs?: string[]; now?: Preview; output?: string; field?: string }
export interface Failure { code?: string; message: string; details?: Details }
const known = (error: unknown): error is Failure => typeof error === "object" && error !== null && typeof (error as Failure).code === "string";
/** The request may have been carried out although nobody can say so. */
export const unclear = (error: unknown) => !known(error) || ["unconfirmed","network","offline","disconnected","lost","timeout","aborted"].includes(error.code!);
export function failureText(error: unknown, where = "아래") {
    return known(error) && !unclear(error) ? error.message : "결과를 받지 못했습니다. 다시 보내지 않고 저장소의 실제 상태를 새로 읽었습니다. " + where + " 상태를 확인한 뒤 결정하세요." + (known(error) && error.code === "unconfirmed" ? " " + error.message : "");
}
export const outputOf = (error: unknown) => known(error) && typeof error.details?.output === "string" ? error.details.output : "";

/** `files` is left out if the page cannot know beforehand which ones it will be. */
interface Seen { ids: Record<string,string>; files?: FileChange[] }
export interface SheetOptions {
    title: string;
    action: string;
    danger?: boolean;
    /** Undefined: something is still missing, so there is nothing to look at yet. */
    request(): Request | undefined;
    /** Extra fields. `change` reads the preview again. */
    fields?(change: () => void): Node[];
    /** What the panel showed when the user asked. Differences are pointed out from the start. */
    shown?: Seen;
    done?(outcome: Outcome): void;
    /** After a lost answer and a new look: tells whether it was carried out all the same. Then nothing is left to decide. */
    lost?(): Promise<boolean>;
}
export interface SheetHost {
    preview(request: Request): Promise<Preview>;
    run(request: Request, seen: Record<string,string>): Promise<Outcome>;
    /** Present lines of a changed file. */
    diff(file: FileChange): Promise<string[]>;
    /** After every attempt, whatever its result. */
    after(): Promise<void>;
}
const list = (title: string, items: Node[], total = items.length) => el("details",{class:"git-facts"},el("summary",{},`${title} ${total}`),el("ul",{},...items.map(i => el("li",{},i))));
const shownFiles = 2000;
const fileText = (f: FileChange) => `${f.code}  ${f.from ? f.from + " → " : ""}${f.path}`;

function shape(request: Request, {facts}: Preview): Node | undefined {
    if (request.kind !== "rebase" || !facts.commitCount) return;
    const own = facts.branch || "현재", n = facts.commitCount, base = facts.base?.slice(0,8) ?? "";
    return el("pre",{class:"git-shape","aria-label":"rebase 전후"},`지금    ${base} ─ (${n}개 커밋) ─ ${own}\n실행 후 ${facts.target?.slice(0,30)} ─ (${n}개 커밋 다시 적용) ─ ${own}`);
}
function facts(request: Request, preview: Preview): Node[] {
    const f = preview.facts, rows: Node[] = [];
    const row = (name: string, value?: string) => { if (value) rows.push(el("div",{class:"git-fact"},el("span",{},name),el("b",{title:value},value))); };
    if (request.kind === "merge") { row("현재 브랜치",f.branch); row("가져올 쪽",`${f.target} (${f.targetSha?.slice(0,8)})`); row("공통 조상",f.base?.slice(0,8)); row("방식",f.fastForward && request.mode !== "no-ff" ? "빨리 감기 (새 커밋 없음)" : "병합 커밋 생성"); }
    else if (request.kind === "push") { row("보낼 브랜치",f.branch); row("원격",f.target); row("원격의 현재 커밋",f.targetSha?.slice(0,8) || "없음 (새 브랜치)"); row("주소",f.remoteUrl); }
    else if (request.kind === "commit") { row("브랜치",f.branch || "분리된 HEAD"); row("작성자",f.author); if (request.amend) row("바뀔 커밋",f.head?.slice(0,8)); row("실행할 훅",f.hooks?.join(", ")); }
    else { row("브랜치",f.branch); row("대상",f.target ? f.target + (f.targetSha ? ` (${f.targetSha.slice(0,8)})` : "") : f.targetSha?.slice(0,8)); row("폴더",f.path); }
    const drawing = shape(request,preview);
    if (drawing) rows.push(drawing);
    if (f.lost?.length) { const lost = list(request.kind === "switch" || request.kind === "branch-create" ? "브랜치 없이 남는 커밋" : "사라지는 커밋",f.lost.map(c => el("span",{},c.sha.slice(0,8) + "  " + c.subject)),f.lost.length); lost.open = true; lost.classList.add("bad"); rows.push(lost); }
    if (f.conflicts) rows.push(f.conflicts.length ? el("p",{class:"bad"},"충돌이 예상되는 파일: " + f.conflicts.slice(0,10).join(", ")) : el("p",{class:"good"},"예상되는 충돌이 없습니다."));
    if (f.commits?.length) rows.push(list(request.kind === "push" ? "보낼 커밋" : request.kind === "rebase" ? "다시 적용할 커밋" : request.kind === "continue" || request.kind === "skip" ? "이어서 처리할 커밋" : "커밋",f.commits.map(c => el("span",{},c.sha.slice(0,8) + "  " + c.subject)),f.commitCount));
    if (f.files?.length) { const files = list(request.kind === "commit" || request.kind === "continue" ? "커밋할 파일" : request.kind === "stash" ? "stash에 넣을 변경" : request.kind === "abort" || request.kind === "skip" ? "되돌아가는 파일" : "바뀌는 파일",f.files.slice(0,shownFiles).map(x => el("span",{},fileText(x))),f.fileCount ?? f.files.length); files.open = request.kind === "commit" || request.kind === "stash" || request.kind === "abort" || request.kind === "skip"; rows.push(files);
        const more = (f.fileCount ?? f.files.length) - Math.min(f.files.length,shownFiles);
        if (more > 0) rows.push(el("p",{class:"warn"},`목록이 길어 ${more}개는 표시하지 않습니다. 표시하지 않은 파일도 모두 포함됩니다.`)); }
    if (f.ignored?.length) { const ignored = list("함께 사라지고 되돌릴 수 없는 파일",f.ignored.map(x => el("span",{},x))); ignored.open = true; rows.push(ignored); }
    if (f.tags?.length) {
        const tags = list("함께 사라지는 태그와 커밋",f.tags.map(x => el("span",{},x)));
        tags.open = true;
        rows.push(tags);
    }
    for (const text of preview.warnings) rows.push(el("p",{class:"warn"},text));
    return rows;
}
/** What is different from the view that the user had, and the files of which the user has to see the new content. */
function news(before: Seen, now: Preview, differs?: string[]): {note: HTMLElement; read: FileChange[]} | undefined {
    const names = new Set((differs ?? Object.keys(before.ids).filter(key => key in now.ids && before.ids[key] !== now.ids[key])).map(nameOf));
    const files = now.facts.files ?? [], earlier = before.files ?? files, old = new Map(earlier.map(f => [fileText(f),f])), fresh = new Set(files.map(fileText));
    const added = files.filter(f => !old.has(fileText(f))), gone = earlier.filter(f => !fresh.has(fileText(f)));
    // The same name with another content is as new as another file. Rows of one path are told apart by their ID.
    const known = new Map(earlier.map(f => [f.id,f.seen])), edited = files.filter(f => old.has(fileText(f)) && f.id && f.seen && known.get(f.id) !== undefined && known.get(f.id) !== f.seen);
    if (!names.size && !added.length && !gone.length && !edited.length) return undefined;
    return {read:[...edited,...added],note:el("div",{class:"git-news",role:"alert"},el("b",{},"확인한 뒤 바뀐 내용이 있습니다" + (names.size ? ": " + [...names].join(", ") : "")),
        ...added.slice(0,20).map(f => el("div",{},"새로 포함됨  " + fileText(f))),...gone.slice(0,20).map(f => el("div",{},"빠짐  " + fileText(f))),...edited.slice(0,20).map(f => el("div",{},"내용이 바뀜  " + fileText(f))),el("div",{},"내용을 확인하고 다시 실행하세요."))};
}

/** One confirmation: show what will happen, run exactly that, and show again if anything moved. */
export function openSheet(root: HTMLElement, host: SheetHost, options: SheetOptions) {
    root.querySelector(".git-sheet")?.remove();
    const before = document.activeElement as HTMLElement | null;
    const body = el("div",{class:"git-sheet-body"}), message = el("div",{class:"git-message",role:"alert"});
    const go = button(options.action,() => void run(),{class:options.danger ? "danger" : "primary",disabled:true});
    const cancel = button("닫기",() => close());
    let preview: Preview | undefined, generation = 0, busy = false, reading = false;
    let old = options.shown;
    const check = el("input",{type:"checkbox",onchange:() => allow()});
    const close = () => { if (busy) return; generation++; sheet.remove(); before?.focus(); };
    const allow = () => { go.disabled = busy || reading || !preview || !!preview.blocked || (!!preview.confirm && !check.checked); };
    /** Shows the present content of what changed. Until it is there, nothing can be confirmed. */
    async function show(files: FileChange[], place: HTMLElement) {
        const mine = generation;
        reading = true; allow();
        for (const file of files.slice(0,20)) {
            const lines = await host.diff(file).catch(() => ["(내용을 읽지 못했습니다. 이 창을 닫고 변경 목록에서 확인하세요.)"]);
            if (mine !== generation) return;
            place.append(el("details",{class:"git-facts git-change"},el("summary",{},fileText(file)),el("pre",{tabIndex:0},...lines.slice(0,400).map(line => el("span",{class:line[0] === "+" ? "plus" : line[0] === "-" ? "minus" : ""},line + "\n")),...(lines.length > 400 ? ["…"] : []))));
            (place.lastElementChild as HTMLDetailsElement).open = true;
        }
        if (files.length > 20) place.append(el("p",{class:"warn"},`바뀐 파일이 ${files.length - 20}개 더 있습니다. 변경 목록에서 확인하세요.`));
        reading = false; allow();
    }
    function draw(changed?: ReturnType<typeof news>) {
        if (!preview) return;
        const request = options.request(), diffs = el("div",{});
        reading = false;
        body.replaceChildren(...(changed ? [changed.note,diffs] : []),...(request ? facts(request,preview) : []));
        if (changed && request?.kind === "commit" && changed.read.length) void show(changed.read,diffs);
        if (preview.blocked) body.append(el("p",{class:"bad"},preview.blocked.message));
        else if (preview.confirm) body.append(el("label",{class:"git-confirm"},check,preview.confirm.message + " 확인했습니다."));
        allow();
    }
    let timer = 0;
    const change = () => { clearTimeout(timer); preview = undefined; allow(); timer = window.setTimeout(() => void look(),150); };
    async function look() {
        const mine = ++generation, request = options.request();
        preview = undefined; reading = false; check.checked = false; message.replaceChildren(); allow();
        if (!request) { body.replaceChildren(); return; }
        body.replaceChildren(el("p",{class:"note"},"확인 중…"));
        try {
            const result = await host.preview(request);
            if (mine !== generation) return;
            preview = result;
            draw(old && news(old,result));
            old = undefined;
        } catch (error) { if (mine === generation) { body.replaceChildren(); fail(error); } }
    }
    function fail(error: unknown) {
        const output = outputOf(error);
        message.replaceChildren(el("p",{},failureText(error,"이 창을 닫고 변경 목록과 기록에서")),...(output ? [el("pre",{tabIndex:0},output)] : []));
    }
    async function run() {
        const request = options.request();
        if (!request || !preview || busy) return;
        const seen = preview, full = seen.confirm ? {...request,[seen.confirm.field]:true} as Request : request;
        let missed = false;
        busy = true; allow(); cancel.disabled = true; message.replaceChildren(el("p",{class:"note"},"실행 중… 훅이 있으면 시간이 걸릴 수 있습니다."));
        try {
            const outcome = await host.run(full,seen.ids);
            busy = false; close();
            options.done?.(outcome);
        } catch (error) {
            busy = false; cancel.disabled = false;
            const details = known(error) ? error.details : undefined;
            if (known(error) && error.code === "changed" && details?.now) {
                message.replaceChildren(); check.checked = false; preview = details.now; generation++;
                draw(news({ids:seen.ids,files:seen.facts.files},details.now,details.differs));
            } else {
                // What it listed was the state before.
                if (missed = unclear(error)) body.replaceChildren();
                preview = undefined; fail(error); allow(); cancel.focus();
            }
        }
        const mine = generation;
        await host.after();
        if (missed && await options.lost?.().catch(() => false) && mine === generation) close();
    }
    const sheet = el("div",{class:"git-sheet",role:"dialog","aria-modal":"true","aria-label":options.title},
        el("form",{},el("h3",{},options.title),...(options.fields?.(change) ?? []),body,message,el("div",{class:"git-line end"},cancel,go)));
    sheet.firstElementChild!.addEventListener("submit",e => { e.preventDefault(); if (!go.disabled) void run(); });
    sheet.addEventListener("keydown",e => {
        e.stopPropagation();
        if (e.key === "Escape") return close();
        if (e.key !== "Tab") return;
        const all = [...sheet.querySelectorAll<HTMLElement>("button:not(:disabled),input,select,textarea,summary")];
        const edge = e.shiftKey ? all[0] : all.at(-1);
        if (document.activeElement === edge) { e.preventDefault(); (e.shiftKey ? all.at(-1) : all[0])?.focus(); }
    });
    root.append(sheet);
    (sheet.querySelector<HTMLElement>("input,select,textarea") ?? cancel).focus();
    void look();
    return {close,refresh:change};
}
