import type { App } from "../app/contract";
import { badge, button, details, field, h, notice, section, textarea, type Tone } from "../ui";
import type { Json } from "./model";
import { raw } from "./runs";
import { example, type Work } from "./work";

type Effect = "read" | "write";
interface Step {
    step: string;
    operation: string;
    effect: Effect;
    state: keyof typeof states;
    input?: Json;
    shows?: Json;
    text?: string;
    calls?: {operation: string; effect: Effect; input: Json; shows?: Json}[];
}
interface Preview { matches: boolean; steps: Step[] }

const states = {
    ready:["실행 예정","good"],skipped:["건너뜀","off"],stops:["여기서 끝남","off"],waits:["답변이나 시간을 기다림","off"],later:["앞 단계 결과 필요","off"],
    invalid:["문제 있음","wait"],unavailable:["미리보기 불가","off"],
} satisfies Record<string,[string,Tone]>;
const writes = (effect: Effect) => effect === "write" ? " · 쓰기 권한" : "";

/** What a run would do with the example. */
function previewResult({matches,steps}: Preview, title: (operation: string) => string) {
    return [
        !matches && notice({kind:"state",text:"이 이벤트는 조건에 맞지 않아 실행하지 않습니다."}),
        ...steps.map(s => {
            const [text,tone] = states[s.state] as [string,Tone], values = s.input !== undefined || s.shows !== undefined;
            const made = section(title(s.operation),[
                s.text && (s.state === "invalid" ? notice({kind:"input",text:s.text}) : h("p",{class:"ui-quiet"},s.text)),
                values && details("입력과 예상 내용",[s.input !== undefined && raw("입력",s.input),s.shows !== undefined && raw("예상 내용",s.shows)],true),
                ...(s.calls ?? []).map(c => raw("코드가 요청할 작업: " + title(c.operation) + writes(c.effect),
                    c.shows === undefined ? c.input : {입력:c.input,예상:c.shows})),
            ],{actions:[h("span",{class:"ui-quiet"},s.step + writes(s.effect)),badge(text,tone)]});
            made.classList.add("auto-card");
            return made;
        }),
    ];
}

export interface PreviewPorts {
    title(operation: string): string;
    /** Refuses a draft that lacks typed text. */
    ready(): boolean;
    failed(error: unknown): void;
}
/** An example event and what the draft would do with it. It changes nothing, so it waits for no other request and holds none up. */
export function previewView(w: Work, app: App, ports: PreviewPorts) {
    const result = h("div");
    const sample = textarea({rows:8,code:true,value:example(w),oninput(v) { w.sample = v; content.error(); }});
    const content = field("예시 이벤트 내용",sample,{hint:"이 이벤트로 실행할 내용을 보여줍니다. 세션을 시작하거나 외부에 쓰지 않습니다."});
    let turn = 0;
    async function look() {
        if (!ports.ready()) return;
        let data: Json;
        try { data = JSON.parse(sample.value) as Json; }
        catch { turn++; content.error("올바른 JSON이 아닙니다."); return; }
        const mine = ++turn, {trigger} = w.draft, type = trigger.type === "event" ? String(trigger.settings.event) : trigger.type;
        try {
            const answer = await app.request<Preview>("automationPreview",{...(w.rule ? {rule:w.rule.id} : {}),project:w.project,draft:w.draft,
                event:{type,data}});
            if (mine !== turn || !result.isConnected) return;
            result.replaceChildren(...previewResult(answer,ports.title).filter(n => !!n));
        } catch (error) {
            if (mine === turn && result.isConnected) ports.failed(error);
        }
    }
    return [content.root,h("div",{class:"ui-actions"},button("미리보기",() => { void look(); })),result];
}
