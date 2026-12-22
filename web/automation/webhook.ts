import type { App } from "../app/contract";
import { button, h, notice, section, type Child } from "../ui";
import type { RuleDetail } from "./model";
import type { Work } from "./work";

/** The address that others send to, and its secret. `show` follows the state of the server and leaves an unchanged part alone:
 *  the secret is shown only once. */
export function webhookPart(w: Work, app: App, once: (act: () => Promise<unknown>) => Promise<void>) {
    const root = h("div");
    let shown = "";
    const state = () => {
        const hook = w.rule?.webhook;
        return JSON.stringify([w.draft.trigger.type === "webhook",hook?.url,hook?.ready,hook?.before]);
    };
    function content(): Child[] {
        const rule = w.rule;
        if (w.draft.trigger.type !== "webhook") return [];
        if (!rule?.webhook) return [section("Webhook 주소",[],{hint:"저장하면 이 컴퓨터에서만 쓸 수 있는 주소가 만들어집니다."})];
        const {url,ready,before} = rule.webhook, secret = h("pre",{hidden:true});
        const moved = before && notice({kind:"state",title:"주소가 바뀌었습니다",
            text:"서버가 이전 포트를 쓸 수 없었습니다. 보통 다른 프로그램이 그 포트를 사용 중일 때 생깁니다. 보내는 쪽에 아래의 새 주소를 넣으세요.\n이전 주소: " + before},
        {next:{label:"새 주소로 바꿨음",run:() => once(async () => {
            w.rule!.webhook = (await app.request<RuleDetail>("automationWebhookMoved",{rule:rule.id})).webhook;
            show();
        })}});
        const renew = button(ready ? "비밀 값 다시 만들기" : "비밀 값 만들기",() => once(async () => {
            const sure = !w.rule!.webhook!.ready
                || await app.confirm({title:"비밀 값 다시 만들기",text:"지금 쓰는 비밀 값은 바로 무효가 됩니다.",action:"다시 만들기",danger:true});
            if (!sure) return;
            const made = await app.request<{secret: string}>("automationWebhook",{rule:rule.id});
            // Whoever gets the new secret gets the new address with it. The server sees it the same way.
            w.rule!.webhook = {url,ready:true};
            shown = state();
            if (moved) moved.remove();
            secret.hidden = false;
            secret.textContent = "Authorization: Bearer " + made.secret + "\n(지금만 표시합니다)";
        }));
        return [section("Webhook 주소",[moved,h("pre",{},url),
            h("p",{class:"ui-quiet"},"POST로 보내고 X-CCC-Delivery에 전달 ID를 넣으세요. 같은 ID는 한 번만 실행합니다. "
                + "서버를 다시 켜도 주소는 보통 그대로입니다. 바뀌면 여기와 알림에 표시합니다."),secret,h("div",{class:"ui-actions"},renew)])];
    }
    function show() {
        const next = state();
        if (next === shown) return;
        shown = next;
        root.replaceChildren(...content().filter((c): c is Node => c instanceof Node));
    }
    show();
    return {root,show};
}
