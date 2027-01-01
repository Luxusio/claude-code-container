import type { FileChange, Outcome, Preview, Request, Status } from "../../src/git/domain/model";
import { RequestError } from "../app/contract";
import { explain } from "../app/errors";
import { button, checkbox, details, dialog, draftOf, field, h, input, leaveDialog, loading, marked, notice, restFocus, setButton } from "../ui";
import { hideTipIf } from "../ui/atoms/tip";
import { mark } from "../ui/element";
import { sendingNow } from "../ui/organisms/held";
import { factsOf, fileText, newsOf, tinted, type Seen } from "./facts";
import { isCancelled, maybeDone, type Target } from "./folder";

export interface Said { text: string; next?: {label: string; run(): unknown} }
/** Why a quick action could not complete without asking the user. */
export interface DirectResult {
    reason: "need-input" | "preview-failed" | "blocked" | "confirm" | "warning" | "untrusted" | "unknown-remote" | "over" | "changed";
    shown?: Seen;
    text?: string;
}
export interface SheetOptions {
    title: string;
    /** The repository this action belongs to. Defaults to the shown one. */
    target?: Target;
    /** The repository state before this action, used for undo attribution when the panel switched away. */
    before?: Status;
    /** Short action name for unseen notifications. Defaults to `title`. */
    what?: string;
    /** The commit or branch that it starts from, if the title does not name it. What was typed for one does not appear for another. */
    about?: string;
    action: string;
    danger?: boolean;
    /** Hides Git terms such as "커밋" and "stash" in sheet facts. */
    plain?: boolean;
    /** For what can take as long as it wants: says what it waits for, and ends it. */
    far?: {says: string; label: string; stop(): unknown};
    /** Aborted as soon as the user does not want it any more, before it has begun. */
    signal?: AbortSignal;
    /** Runs at once if there is nothing that the user has to read first. */
    quick?: boolean;
    /** Undefined: something is still missing, so there is nothing to look at yet. */
    request(): Request | undefined;
    /** Extra fields. `change` reads the preview again. */
    fields?(change: () => void): Node[];
    /** What the panel showed when the user asked. Differences are pointed out from the start. */
    shown?: Seen;
    /** Why this cannot be wanted any more, whatever Git would allow. */
    over?(preview: Preview): string | undefined;
    /** Where the user can do something about this refusal. The dialog closes for it. */
    way?(code: string): {label: string; run(): unknown} | undefined;
    /** What follows from it, also if the panel shows something else by then. */
    done?(outcome: Outcome): void;
    /** How it went, if that is more than what the user sees anyway. */
    says?(outcome: Outcome, preview?: Preview): Said | undefined;
    /** After a lost answer and a new look: tells whether it was carried out all the same. Then nothing is left to decide. */
    lost?(): Promise<boolean>;
    /** Called right before `host.run` starts in `runDirectly` (so quick-preview cancellation knows the run has begun). */
    started?(): void;
    /** Nothing more follows: it was carried out, or the user left it. `unsure`: the run failed with an unconfirmed/timeout outcome. */
    ended?(unsure?: boolean): unknown;
}
export interface SheetHost {
    /** The folder. */
    about: string;
    preview(request: Request, signal?: AbortSignal): Promise<Preview>;
    run(request: Request, seen: Record<string,string>, preview?: Preview): Promise<Outcome>;
    /** Shows what this request would start or change on this computer, and allows it if the user wants that. */
    allow(request: Request, wanted: NonNullable<Preview["untrusted"]>): Promise<unknown>;
    /** Gives Git the name and the address of the user. */
    author(name: string, email: string): Promise<unknown>;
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

/** What the user reads, ticks and opens in the dialog, without the refusal. */
const contentOf = ({facts,warnings,confirm,untrusted}: Preview) => JSON.stringify([facts,warnings,confirm,untrusted]);

/** Looks at a request like the dialog does and runs exactly that, if there is nothing to read first. `known`: the user has agreed to
 *  this address before. Answers what the dialog has to point out if it is needed after all, or nothing if it is not. */
export async function runDirectly(host: SheetHost, options: SheetOptions, known: (preview: Preview) => boolean): Promise<DirectResult | undefined> {
    const {shown} = options, request = options.request();
    if (!request) return {reason:"need-input",shown};
    // The dialog looks again and tells why it could not be read.
    const preview = await host.preview(request,options.signal).catch(() => undefined);
    if (options.signal?.aborted) return undefined;
    if (!preview) return {reason:"preview-failed",shown};
    if (preview.untrusted) return {reason:"untrusted",shown};
    if (preview.blocked) return {reason:"blocked",shown,text:preview.blocked.message};
    const over = options.over?.(preview);
    if (over) return {reason:"over",shown,text:over};
    if (!known(preview)) return {reason:"unknown-remote",shown};
    if (preview.confirm) return {reason:"confirm",shown};
    if (!plain(preview)) return {reason:"warning",shown};
    if (shown && newsOf(shown,preview)) return {reason:"changed",shown};
    try {
        options.started?.();
        const outcome = await host.run(request,preview.ids,preview);
        options.done?.(outcome);
        await host.after();
    } catch (error) {
        await host.after();
        if (error instanceof RequestError && error.code === "changed") return {reason:"changed",shown:{ids:preview.ids,files:preview.facts.files}};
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
    // The user has sent it before the preview was there. It runs then, if there is nothing to read first.
    let sent = false;
    let old = options.shown;
    /** The look that is on its way. It can wait for a remote, so it ends when nobody wants it any more. */
    let asking: AbortController | undefined;
    /** Active `run()` promise so closing the dialog mid-run defers `ended` until the run settles. */
    let running: Promise<void> | undefined;
    async function ask(request: Request) {
        asking?.abort();
        const mine = asking = new AbortController();
        try { return await host.preview(request,mine.signal); }
        finally { if (asking === mine) asking = undefined; }
    }
    /** The shown refusal that passes by itself. */
    let waiting: HTMLElement | undefined, fieldBox: HTMLElement | undefined;

    function reason() {
        if (failure) return failure;
        if (!options.request()) return "빈 칸을 먼저 채우세요.";
        if (!preview || reading) return "실행할 내용을 확인하는 중입니다.";
        if (preview.blocked || options.over?.(preview)) return "위에 적힌 이유로 지금은 실행할 수 없습니다.";
        return preview.confirm && !sure ? "위 내용을 읽고 먼저 확인 표시를 하세요." : "";
    }
    const hold = (on: boolean) => {
        const box = go.closest("dialog");
        if (!box) return;
        mark(box,"closedby",on ? "none" : undefined);
        if (!on) hideTipIf(box,sendingNow);
    };
    const allow = () => {
        if (fieldBox) fieldBox.inert = busy;
        setButton(go,{busy,blocked:busy ? "" : reason()});
    };
    function leave() {
        if (!busy) return close();
        const {far} = options;
        if (!far) return;
        setButton(cancel,{blocked:"멈추는 중입니다."});
        void Promise.resolve().then(() => far.stop()).then(ok => {
            if (ok === false && busy && open) setButton(cancel,{label:far.label,blocked:""});
        },error => {
            if (busy && open) setButton(cancel,{label:far.label,blocked:""});
            if (!open) return host.failed(error);
            const shown = explain(error);
            if (shown) message.replaceChildren(notice(shown));
        });
    }

    /** Shows the present content of what changed. Until it is there, nothing can be confirmed. */
    async function show(files: FileChange[], place: HTMLElement) {
        const mine = generation;
        reading = true;
        allow();
        for (const file of files.slice(0,filesShown)) {
            const lines = await host.diff(file).catch(() => ["(내용을 읽지 못했습니다. 이 창을 닫고 변경 목록에서 확인하세요.)"]);
            if (mine !== generation) return;
            const box = details(fileText(file),[h("pre",{tabIndex:0},...lines.slice(0,linesShown).map(line => h("span",{class:lineClass(line)},...marked(line + "\n"))),
                lines.length > linesShown && "…")],true);
            box.classList.add("git-facts","git-change");
            place.append(box);
        }
        if (files.length > filesShown) place.append(tinted("warn",`바뀐 파일이 ${files.length - filesShown}개 더 있습니다. 변경 목록에서 확인하세요.`));
        reading = false;
        allow();
    }
    /** Without a name Git makes no commit. A user who never used Git has none. */
    function askAuthor() {
        const name = input({max:200}), email = input({type:"email",max:200,placeholder:"name@example.com"});
        const save = button("이름 저장하고 계속",() => void keep(),{kind:"main"});
        let saving = false;
        async function keep() {
            if (saving) return;
            saving = true;
            setButton(save,{busy:true});
            try {
                await host.author(name.value,email.value);
                if (!open) return;
                const looked = look();
                restFocus(body);
                await looked;
            }
            catch (error) {
                if (!open) return host.failed(error);
                setButton(save,{busy:false});
                const shown = explain(error);
                if (shown) message.replaceChildren(notice(shown));
            } finally {
                saving = false;
            }
        }
        const root = h("div",{class:"git-author",onkeydown(event: KeyboardEvent) {
            if (event.key !== "Enter" || event.isComposing || event.keyCode === 229 || event.target === save) return;
            event.preventDefault();
            if (event.repeat) return;
            void keep();
        }},h("p",{},"Git은 변경을 저장할 때마다 누가 했는지 이름과 이메일을 함께 적습니다. 이 컴퓨터에서 한 번만 입력하면 됩니다."),
        field("이름",name).root,field("이메일",email,{hint:"저장소를 올리면 다른 사람에게도 보입니다. 가입이나 로그인에는 쓰지 않습니다."}).root,h("div",{class:"ui-actions"},save));
        setTimeout(() => name.focus());
        return root;
    }
    function draw(changed?: ReturnType<typeof newsOf>) {
        if (!preview) return;
        const request = options.request(), contents = h("div"), {blocked,confirm} = preview;
        reading = false;
        sure = false;
        const over = options.over?.(preview);
        if (over) {
            body.replaceChildren(notice({kind:"state",text:over}));
            return allow();
        }
        body.replaceChildren(...(changed ? [changed.note,contents] : []));
        for (const fact of request ? factsOf(request,preview,options.plain) : []) if (fact) body.append(fact);
        if (changed && request?.kind === "commit" && changed.read.length) void show(changed.read,contents);
        if (blocked?.code === "no-author") body.append(askAuthor());
        else if (blocked) {
            const way = options.way?.(blocked.code), told: HTMLElement = notice({kind:"state",text:blocked.message},{next:way && {label:way.label,run() { if (leaveDialog(told)) way.run(); }}});
            body.append(told);
            waiting = blocked.code === "closing" ? told : undefined;
            if (waiting) lookAgain();
        }
        const {untrusted} = preview;
        if (request && untrusted) body.append(h("div",{class:"ui-actions"},button("내용 보기…",() => void host.allow(request,untrusted).then(() => {
            if (!open) return;
            const looked = look();
            // The button is gone. The keys go on where the answer will stand.
            restFocus(body);
            return looked;
        },tell))));
        else if (confirm) body.append(h("div",{class:"git-confirm"},checkbox(confirm.message + " 확인했습니다.",{onchange(checked) {
            sure = checked;
            allow();
        }})));
        allow();
    }
    /** What the refusal waits for ends by itself, so the user need not ask again. What they ticked or opened meanwhile stays. */
    function lookAgain() {
        const mine = generation;
        timer = window.setTimeout(async () => {
            const request = options.request(), before = preview;
            if (!request || !before) return;
            try {
                const result = await ask(request);
                if (mine !== generation) return;
                const isSame = contentOf(result) === contentOf(before);
                preview = result;
                if (!isSame || result.blocked && result.blocked.code !== "closing") return draw(!isSame ? newsOf({ids:before.ids,files:before.facts.files},result) : undefined);
                if (result.blocked) return lookAgain();
                waiting?.remove();
                allow();
            } catch (error) {
                if (mine !== generation) return;
                preview = undefined;
                body.replaceChildren();
                tell(error);
            }
        },2000);
    }
    function change() {
        if (busy) return;
        clearTimeout(timer);
        // An answer to the earlier request says nothing about this one.
        generation++;
        asking?.abort();
        preview = undefined;
        failure = "";
        sent = false;
        allow();
        timer = window.setTimeout(() => void look(),150);
    }
    async function look() {
        if (busy) return;
        clearTimeout(timer);
        const mine = ++generation, request = options.request();
        preview = undefined;
        reading = false;
        message.replaceChildren();
        body.replaceChildren(...(request ? [loading("확인 중")] : []));
        allow();
        if (!request) return;
        try {
            const result = await ask(request);
            if (mine !== generation) return;
            preview = result;
            // Nobody pressed for an address that was not on the screen yet: a session can change it, and what runs here counts as agreed.
            const news = old && newsOf(old,result), now = sent && !options.danger && !news && !result.facts.remoteUrl && plain(result);
            old = undefined;
            sent = false;
            draw(news);
            // Refuses by itself what must not run.
            if (now) void run();
        } catch (error) {
            if (mine !== generation) return;
            sent = false;
            body.replaceChildren();
            tell(error);
        }
    }
    function tell(error: unknown) {
        const shown = explain(error);
        if (!open) return host.failed(error);
        failure = shown?.kind === "input" ? "입력한 내용을 먼저 고치세요." : "이 창을 닫고 현재 상태를 확인한 뒤 다시 여세요.";
        // The page tells it already if the panel cannot.
        message.replaceChildren(...(isCancelled(error) ? [h("p",{class:"ui-quiet",attrs:{role:"status"}},error.original)] : []));
        if (isCancelled(error)) return allow();
        const where = " 다시 보내지 않고 저장소의 실제 상태를 새로 읽었습니다. 이 창을 닫고 변경 목록과 기록에서 상태를 확인한 뒤 결정하세요.";
        if (shown) message.replaceChildren(notice(maybeDone(error) ? {...shown,text:shown.text + where} : shown));
        allow();
    }
    async function run() {
        const request = options.request();
        if (!request || !preview || busy || reason()) return;
        let finish!: () => void;
        running = new Promise<void>(resolve => { finish = resolve; });
        try {
            const seen = preview, full = seen.confirm ? {...request,[seen.confirm.field]:true} as Request : request;
            let missed = false;
            busy = true;
            hold(true);
            allow();
            const {far} = options;
            setButton(cancel,far ? {label:far.label} : {blocked:"실행이 끝난 뒤 닫을 수 있습니다."});
            message.replaceChildren(h("p",{class:"ui-quiet",attrs:{role:"status"}},far?.says ?? "실행 중… 훅이 있으면 시간이 걸릴 수 있습니다."));
            let outcome: Outcome | undefined;
            try {
                outcome = await host.run(full,seen.ids,seen);
            } catch (error) {
                busy = false;
                hold(false);
                setButton(cancel,{label:"닫기",blocked:""});
                const changed = error instanceof RequestError && error.code === "changed";
                const now = changed ? error.details as {now?: Preview; differs?: string[]} | undefined : undefined;
                if (open && now?.now) {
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
                    if (open) restFocus(message.childElementCount ? message : body);
                }
            }
            if (outcome) {
                busy = false;
                hold(false);
                host.agreed?.(seen);
                close();
                options.done?.(outcome);
            }
            const mine = generation;
            await host.after();
            if (missed && await options.lost?.().catch(() => false) && mine === generation) close();
        } finally {
            busy = false;
            hold(false);
            if (fieldBox) fieldBox.inert = false;
            running = undefined;
            finish();
        }
    }

    const fields = options.fields?.(change) ?? [];
    fieldBox = fields.length ? h("div",{class:"git-sheet-body"},...fields) : undefined;
    cancel.autofocus = !fields.length;
    void dialog(options.title,done => {
        close = () => { open = false; done(); };
        const form = h("form",{class:"git-sheet",method:"dialog",onsubmit(event: Event) {
            event.preventDefault();
            void run();
        },onkeydown(event: KeyboardEvent) { if (busy && event.key === "Escape") event.preventDefault(); }},
        ...(fieldBox ? [fieldBox] : []),body,message,h("div",{class:"ui-actions end"},cancel,go));
        // Enter in a field presses the button too. While that is blocked, no press gets past it.
        form.addEventListener("click",event => { if (go.contains(event.target as Node) && !preview && !busy && !failure && options.request()) sent = true; },true);
        return [form];
    },{draft:draftOf(host.about + " " + (options.about ?? ""))}).then(async () => {
        open = false;
        generation++;
        asking?.abort();
        clearTimeout(timer);
        await running;
        try { await options.ended?.(); }
        catch (error) { host.failed(error); }
    },error => { host.failed(error); });
    void look();
    return {get open() { return open; },close:() => close()};
}
