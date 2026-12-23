import type { FileChange, Outcome, Preview, Request } from "../../src/git/domain/model";
import { RequestError } from "../app/contract";
import { explain } from "../app/errors";
import { button, checkbox, details, dialog, draftOf, h, loading, notice, setButton } from "../ui";
import { factsOf, fileText, newsOf, tinted, type Seen } from "./facts";
import { maybeDone } from "./folder";
import { outputOf } from "./message";

export interface Said { text: string; next?: {label: string; run(): unknown} }
export interface SheetOptions {
    title: string;
    action: string;
    danger?: boolean;
    /** Runs at once if there is nothing that the user has to read first. */
    quick?: boolean;
    /** Undefined: something is still missing, so there is nothing to look at yet. */
    request(): Request | undefined;
    /** Extra fields. `change` reads the preview again. */
    fields?(change: () => void): Node[];
    /** What the panel showed when the user asked. Differences are pointed out from the start. */
    shown?: Seen;
    /** What follows from it, also if the panel shows something else by then. */
    done?(outcome: Outcome): void;
    /** How it went, if that is more than what the user sees anyway. */
    says?(outcome: Outcome): Said | undefined;
    /** After a lost answer and a new look: tells whether it was carried out all the same. Then nothing is left to decide. */
    lost?(): Promise<boolean>;
}
export interface SheetHost {
    preview(request: Request): Promise<Preview>;
    run(request: Request, seen: Record<string,string>): Promise<Outcome>;
    /** Present lines of a changed file. */
    diff(file: FileChange): Promise<string[]>;
    /** The user has read this and wants it. */
    agreed?(preview: Preview): void;
    /** After every attempt, whatever its result. */
    after(): Promise<void>;
    /** Nobody sees the dialog any more. */
    failed(error: unknown): void;
}
const linesShown = 400, filesShown = 20;
const lineClass = (line: string) => line[0] === "+" ? "plus" : line[0] === "-" ? "minus" : "";

/** Nothing is refused, asked, lost or in conflict, there is no warning, and everything is as the panel showed it. */
const plain = ({blocked,confirm,warnings,facts:{lost,conflicts,ignored}}: Preview) =>
    !blocked && !confirm && !warnings.length && !lost?.length && !conflicts?.length && !ignored?.length;

/** Looks at a request like the dialog does and runs exactly that, if there is nothing to read first. `known`: the user has agreed to
 *  these hooks before. Answers what the dialog has to point out if it is needed after all, or nothing if it is not. */
export async function runDirectly(host: SheetHost, options: SheetOptions, known: (preview: Preview) => boolean): Promise<{shown?: Seen} | undefined> {
    const {shown} = options, request = options.request();
    if (!request) return {shown};
    // The dialog looks again and tells why it could not be read.
    const preview = await host.preview(request).catch(() => undefined);
    if (!preview || !plain(preview) || !known(preview) || (shown && newsOf(shown,preview))) return {shown};
    try {
        const outcome = await host.run(request,preview.ids);
        options.done?.(outcome);
        await host.after();
    } catch (error) {
        await host.after();
        if (error instanceof RequestError && error.code === "changed") return {shown:{ids:preview.ids,files:preview.facts.files}};
        if (!maybeDone(error) || !await options.lost?.().catch(() => false)) host.failed(error);
    }
    return undefined;
}
/** One confirmation: show what will happen, run exactly that, and show again if anything moved. Returns the way to close it. */
export function openSheet(host: SheetHost, options: SheetOptions) {
    const body = h("div",{class:"git-sheet-body"}), message = h("div",{class:"git-message"});
    const go = button(options.action,undefined,{kind:options.danger ? "danger" : "main",submit:true});
    const cancel = button("닫기",() => leave());
    let close: () => void = () => { /* replaced below */ };
    let preview: Preview | undefined, generation = 0, timer = 0;
    let busy = false, reading = false, sure = false, open = true, failure = "";
    let old = options.shown;

    function reason() {
        if (failure) return failure;
        if (!options.request()) return "빈 칸을 먼저 채우세요.";
        if (!preview || reading) return "실행할 내용을 확인하는 중입니다.";
        if (preview.blocked) return "위에 적힌 이유로 지금은 실행할 수 없습니다.";
        return preview.confirm && !sure ? "위 내용을 읽고 먼저 확인 표시를 하세요." : "";
    }
    const allow = () => setButton(go,{busy,blocked:busy ? "" : reason()});
    function leave() { if (!busy) close(); }

    /** Shows the present content of what changed. Until it is there, nothing can be confirmed. */
    async function show(files: FileChange[], place: HTMLElement) {
        const mine = generation;
        reading = true;
        allow();
        for (const file of files.slice(0,filesShown)) {
            const lines = await host.diff(file).catch(() => ["(내용을 읽지 못했습니다. 이 창을 닫고 변경 목록에서 확인하세요.)"]);
            if (mine !== generation) return;
            const box = details(fileText(file),[h("pre",{tabIndex:0},...lines.slice(0,linesShown).map(line => h("span",{class:lineClass(line)},line + "\n")),
                lines.length > linesShown && "…")],true);
            box.classList.add("git-facts","git-change");
            place.append(box);
        }
        if (files.length > filesShown) place.append(tinted("warn",`바뀐 파일이 ${files.length - filesShown}개 더 있습니다. 변경 목록에서 확인하세요.`));
        reading = false;
        allow();
    }
    function draw(changed?: ReturnType<typeof newsOf>) {
        if (!preview) return;
        const request = options.request(), contents = h("div"), {blocked,confirm} = preview;
        reading = false;
        sure = false;
        body.replaceChildren(...(changed ? [changed.note,contents] : []));
        for (const fact of request ? factsOf(request,preview) : []) if (fact) body.append(fact);
        if (changed && request?.kind === "commit" && changed.read.length) void show(changed.read,contents);
        if (blocked) body.append(notice({kind:"state",text:blocked.message}));
        else if (confirm) body.append(h("div",{class:"git-confirm"},checkbox(confirm.message + " 확인했습니다.",{onchange(checked) {
            sure = checked;
            allow();
        }})));
        allow();
    }
    function change() {
        clearTimeout(timer);
        // An answer to the earlier request says nothing about this one.
        generation++;
        preview = undefined;
        failure = "";
        allow();
        timer = window.setTimeout(() => void look(),150);
    }
    async function look() {
        const mine = ++generation, request = options.request();
        preview = undefined;
        reading = false;
        message.replaceChildren();
        body.replaceChildren(...(request ? [loading("확인 중")] : []));
        allow();
        if (!request) return;
        try {
            const result = await host.preview(request);
            if (mine !== generation) return;
            preview = result;
            draw(old && newsOf(old,result));
            old = undefined;
        } catch (error) {
            if (mine !== generation) return;
            body.replaceChildren();
            tell(error);
        }
    }
    function tell(error: unknown) {
        const shown = explain(error), output = outputOf(error);
        if (!open) return host.failed(error);
        failure = shown?.kind === "input" ? "입력한 내용을 먼저 고치세요." : "이 창을 닫고 현재 상태를 확인한 뒤 다시 여세요.";
        // The page tells it already if the panel cannot.
        message.replaceChildren();
        const where = " 다시 보내지 않고 저장소의 실제 상태를 새로 읽었습니다. 이 창을 닫고 변경 목록과 기록에서 상태를 확인한 뒤 결정하세요.";
        if (shown) message.replaceChildren(notice(maybeDone(error) ? {...shown,text:shown.text + where} : shown),...(output ? [output] : []));
        allow();
    }
    async function run() {
        const request = options.request();
        if (!request || !preview || busy || reason()) return;
        host.agreed?.(preview);
        const seen = preview, full = seen.confirm ? {...request,[seen.confirm.field]:true} as Request : request;
        let missed = false;
        busy = true;
        allow();
        setButton(cancel,{blocked:"실행이 끝난 뒤 닫을 수 있습니다."});
        message.replaceChildren(h("p",{class:"ui-quiet",attrs:{role:"status"}},"실행 중… 훅이 있으면 시간이 걸릴 수 있습니다."));
        try {
            const outcome = await host.run(full,seen.ids);
            busy = false;
            close();
            options.done?.(outcome);
        } catch (error) {
            busy = false;
            setButton(cancel,{blocked:""});
            const changed = error instanceof RequestError && error.code === "changed";
            const now = changed ? error.details as {now?: Preview; differs?: string[]} | undefined : undefined;
            if (now?.now) {
                message.replaceChildren();
                preview = now.now;
                generation++;
                draw(newsOf({ids:seen.ids,files:seen.facts.files},now.now,now.differs));
            } else {
                missed = maybeDone(error);
                // What it listed was the state before.
                if (missed) body.replaceChildren();
                preview = undefined;
                tell(error);
                cancel.focus();
            }
        }
        const mine = generation;
        await host.after();
        if (missed && await options.lost?.().catch(() => false) && mine === generation) close();
    }

    const fields = options.fields?.(change) ?? [];
    cancel.autofocus = !fields.length;
    void dialog(options.title,done => {
        close = done;
        return [h("form",{class:"git-sheet",method:"dialog",onsubmit(event: Event) {
            event.preventDefault();
            void run();
        },onkeydown(event: KeyboardEvent) { if (busy && event.key === "Escape") event.preventDefault(); }},
        ...fields,body,message,h("div",{class:"ui-actions end"},cancel,go))];
    },{draft:draftOf}).then(() => {
        open = false;
        generation++;
        clearTimeout(timer);
    });
    void look();
    return {close:() => close()};
}
