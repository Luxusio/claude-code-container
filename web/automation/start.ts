import { button, h, row, textarea } from "../ui";
import { examples, type Example } from "./wish";
import { isComposed } from "../ui/composing";

export interface StartPorts {
    /** Where the user can go back to a list. */
    back?(): void;
    zone: string;
    /** What the user wrote before. */
    text?: string;
    /** Whether an example can work here. Without a connection it leads to the place to make one. */
    has(need: NonNullable<Example["needs"]>): "ready" | "connect" | "missing";
    connect(need: NonNullable<Example["needs"]>): void;
    said(text: string): void;
    example(wish: NonNullable<Example["wish"]>): void;
    empty(): void;
    /** Automations that come with plugins. They stand right below the sentence. The element stays the same, and whoever gives it fills it. */
    prepared?: HTMLElement;
}
/** Starts a new rule with one sentence. */
export function startView(ports: StartPorts) {
    const text = textarea({rows:3,max:4000,label:"무엇을 자동으로 할까요?",placeholder:"예: 내 Jira 이슈가 새로 생기면 개발을 시작해 줘"});
    text.value = ports.text ?? "";
    const make = () => { if (text.value.trim()) ports.said(text.value); else text.focus(); };
    text.addEventListener("keydown",event => {
        // Enter that ends a Korean syllable is no request.
        if (event.key !== "Enter" || event.shiftKey || isComposed(event)) return;
        event.preventDefault();
        make();
    });
    const list = h("div");
    function draw() {
        list.replaceChildren(...examples(ports.zone).flatMap(e => {
            const state = e.needs ? ports.has(e.needs) : "ready";
            if (state === "missing") return [];
            return [row({title:e.title,detail:state === "connect" && "연결 필요",open:() => {
                if (state === "connect") return ports.connect(e.needs!);
                if (e.wish) return ports.example(e.wish);
                text.value = e.said;
                text.focus();
            }})];
        }));
    }
    draw();
    return {
        root:h("div",{class:"auto-start"},ports.back && button("← 자동화 목록",ports.back,{kind:"quiet"}),h("h2",{},"무엇을 자동으로 할까요?"),
            h("div",{class:"auto-ask"},text,button("만들기",make,{kind:"main"})),ports.prepared,
            h("h3",{class:"ui-quiet"},"바로 쓸 수 있는 예시"),list,button("빈 자동화로 직접 만들기",ports.empty,{kind:"quiet"})),
        draw,
        focus() { text.focus(); },
        dirty:() => !!text.value.trim(),
    };
}
