import { button, code, h, notice, section, type Child } from "../ui";
import { keepPlace } from "./focus";
import type { Work } from "./work";

export interface WebhookPorts {
    /** Tells the server that the sender has the new address. */
    moved(w: Work): Promise<unknown>;
    /** Makes a secret. The one before is invalid from then on. */
    renew(w: Work): Promise<unknown>;
}
/** The address that others send to, and its secret, as the Work has them. `show` leaves an unchanged part alone. */
export function webhookPart(w: Work, {moved,renew}: WebhookPorts) {
    const root = h("div");
    let shown = "";
    const state = () => {
        const hook = w.rule?.webhook;
        return JSON.stringify([w.draft.trigger.type === "webhook",hook?.url,hook?.ready,hook?.before,w.secret?.text]);
    };
    function content(): Child[] {
        const {secret} = w;
        if (w.draft.trigger.type !== "webhook") {
            if (!secret) return [];
            secret.shown = true;
            return [section("Webhook 비밀 값",[code("Authorization: Bearer " + secret.text,"비밀 값"),
                h("p",{class:"ui-quiet"},"비밀 값은 지금만 표시합니다.")])];
        }
        if (!w.rule?.webhook) return [section("Webhook 주소",[],{hint:"저장하면 이 컴퓨터에서만 쓸 수 있는 주소가 만들어집니다."})];
        const {url,ready,before} = w.rule.webhook;
        const changed = before && notice({kind:"state",title:"주소가 바뀌었습니다",
            text:"서버가 이전 포트를 쓸 수 없었습니다. 보통 다른 프로그램이 그 포트를 사용 중일 때 생깁니다. 보내는 쪽에 아래의 새 주소를 넣으세요.\n이전 주소: " + before},
        {next:{label:"새 주소로 바꿨음",run:() => moved(w)}});
        if (secret) secret.shown = true;
        return [section("Webhook 주소",[changed,code(url,"주소"),
            h("p",{class:"ui-quiet"},"POST로 보내고 X-CCC-Delivery에 전달 ID를 넣으세요. 같은 ID는 한 번만 실행합니다. "
                + "서버를 다시 켜도 주소는 보통 그대로입니다. 바뀌면 여기와 알림에 표시합니다."),
            secret && code("Authorization: Bearer " + secret.text,"비밀 값"),secret && h("p",{class:"ui-quiet"},"비밀 값은 지금만 표시합니다."),
            h("div",{class:"ui-actions"},button(ready ? "비밀 값 다시 만들기" : "비밀 값 만들기",() => renew(w)))])];
    }
    function show() {
        const next = state();
        if (next === shown) return;
        shown = next;
        // A button that is gone gives its place to none: the other one ends the secret in use.
        const back = keepPlace(root);
        root.replaceChildren(...content().filter((c): c is Node => c instanceof Node));
        back();
    }
    show();
    return {root,show};
}
