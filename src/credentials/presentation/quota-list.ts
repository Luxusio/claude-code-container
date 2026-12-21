import type { Quota } from "../domain/quota.js";
export const names = { claude: "Claude", codex: "Codex", agy: "Antigravity" };
export const status = { ready: "", login: "로그인 확인 필요", failed: "조회 실패", unsupported: "지원되지 않는 사용량 형식 또는 런타임", limited: "조회 횟수 제한 · 잠시 후 재시도" };
const date = (time: number) => new Date(time).toLocaleString("ko-KR", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
export const reset = (time?: number) => time ? date(time) + " 초기화" : "초기화 시각 미제공";
const escape = (s: string) => s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");

// The session identifies a runtime, not the account chosen by its router.
// Label the profile and window explicitly; never sum overlapping account limits.
export function quotaSummary(rows: Quota[]) {
    const row = rows.find(r => r.windows.length) ?? rows[0];
    if (!row) return "잔여량 · 계정 없음";
    const window = row.windows[0];
    const value = window ? window.label + " " + window.remaining + "% 남음" : status[row.state];
    return names[row.provider] + " · " + row.profile + " · " + value + (rows.length > 1 ? "  +" + (rows.length - 1) : "");
}

export function quotaList(rows: Quota[], at: number, threshold: number) {
    return `<div class="quota"><h2>계정별 잔여량</h2><small>${date(at)} 기준 · 60초 캐시 · 동일 계정의 프로필은 한도를 공유합니다.</small>
    ${Object.entries(names).map(([key,name])=>{
        const group = rows.filter(r => r.provider === key);
        if (!group.length) return "";
        return `<section><h3><i class="logo ${key}"></i>${name}</h3>${group.map(r=>`<div class="account"><code>${escape(r.profile)}</code>
        <div>${r.windows.map(w=>`<div class="window"><span>${escape(w.label)}</span><meter min="0" max="100" value="${w.remaining}" class="${w.remaining < threshold ? "low":""}"></meter><b>${w.remaining}%</b><small>${reset(w.reset)}</small></div>`).join("") || status[r.state]}</div></div>`).join("")}</section>`;
    }).join("") || "<p>표시할 계정이 없습니다.</p>"}</div>`;
}
