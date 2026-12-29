// Requests to Slack, shared by the steps (`main.mjs`) and the tools for agents (`server.mjs`).

/** An error for the user. CCC shows only the message of an error that has a code. */
export const problem = (code, message, more) => Object.assign(new Error(message), { code, ...more });

const login = "Slack 봇 토큰이 없거나 더는 쓸 수 없습니다. 계정 및 설정 → 플러그인 → Slack에서 토큰을 다시 입력하세요.";
const known = {
    not_authed: ["login", login], invalid_auth: ["login", login], token_revoked: ["login", login], token_expired: ["login", login], account_inactive: ["login", login],
    channel_not_found: ["not-found", "Slack 채널이나 사용자를 찾을 수 없습니다. ID를 확인하세요. 비공개 채널이면 봇을 먼저 초대하세요."],
    not_in_channel: ["not-invited", "봇이 이 채널에 없습니다. Slack 채널에서 /invite로 봇을 초대하세요."],
    is_archived: ["not-found", "보관된 채널입니다."],
    thread_not_found: ["not-found", "Slack 스레드를 찾을 수 없습니다."],
    no_permission: ["not-invited", "봇이 이 채널에 쓸 수 없습니다. 채널에 초대했는지 확인하세요."],
};
/** The request never left this computer, so nothing can have been written. */
const unsent = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"]);
const distrusted = /^(UNABLE_TO_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$)/;
/** Why no connection to Slack came about, and what helps. Undefined: there may have been one. */
function apart(error) {
    const code = String(error?.cause?.code ?? "");
    let status;
    for (let at = error?.cause, depth = 0; at && depth < 5 && !status; at = at.cause, depth++) status = /^Proxy response \((\d+)\)/.exec(at.message)?.[1];
    if (status === "407") return "프록시가 로그인을 요구합니다. HTTPS_PROXY에 http://사용자:비밀번호@프록시주소:포트 형식으로 넣고 CCC를 다시 시작하세요.";
    if (status && status >= "500") return "프록시가 Slack에 연결하지 못했습니다. 잠시 뒤 다시 시도하세요.";
    if (status) return "프록시가 연결을 막았습니다. 네트워크 관리자에게 slack.com을 열어 달라고 요청하세요.";
    if (distrusted.test(code)) return "인증서를 확인할 수 없습니다. 회사 인증서 파일의 경로를 NODE_EXTRA_CA_CERTS에 넣고 CCC를 다시 시작하세요.";
    if (unsent.has(code)) return "네트워크 연결을 확인하세요. 프록시를 쓰면 HTTPS_PROXY의 주소도 확인하세요 (" + code + ").";
}

/** @param {{token?: unknown, url?: unknown}} settings @param {string} method @param {Record<string, unknown>} input */
export async function ask(settings, method, input = {}, { signal, write = false } = {}) {
    if (typeof settings.token !== "string" || !settings.token) throw problem("login", login);
    const lost = why => write ? problem("unconfirmed", "Slack의 답을 받지 못해 보냈는지 알 수 없습니다. " + why) : problem("unreachable", "Slack에 연결하지 못했습니다. " + why);
    const body = new URLSearchParams(Object.entries(input).filter(([, v]) => v !== undefined).map(([k, v]) => [k, typeof v === "object" ? JSON.stringify(v) : String(v)]));
    const limits = [AbortSignal.timeout(20000), ...(signal ? [signal] : [])];
    let response, answer;
    try {
        response = await fetch(new URL("/api/" + method, String(settings.url || "https://slack.com")), {
            method: "POST", body, redirect: "error", headers: { authorization: "Bearer " + settings.token }, signal: AbortSignal.any(limits),
        });
        if (response.status !== 429) answer = await response.json();
    } catch (error) {
        const code = error?.cause?.code, why = apart(error);
        if (why) throw problem("unreachable", "Slack에 연결하지 못했습니다. " + why);
        throw lost(error?.name === "TimeoutError" ? "20초 안에 답이 없었습니다." : String(code ?? error?.name ?? ""));
    }
    if (response.status === 429 || answer?.error === "ratelimited" || answer?.error === "rate_limited")
        throw problem("limited", "Slack의 요청 한도에 걸렸습니다.", { seconds: Math.min(3600, Math.max(1, Number(response.headers.get("retry-after")) || 30)) });
    if (response.status >= 500 || typeof answer?.ok !== "boolean") throw lost("응답 " + response.status);
    if (answer.ok) return answer;
    if (answer.error === "missing_scope") throw problem("permission", "Slack 앱에 권한이 없습니다: " + (answer.needed ?? "") + ". 앱의 OAuth & Permissions에서 더한 뒤 다시 설치하세요.");
    // Slack failed inside. It may have written already.
    if (["internal_error", "fatal_error", "service_unavailable", "request_timeout"].includes(answer.error)) throw lost(answer.error);
    const [code, message] = known[answer.error] ?? ["refused", "Slack이 요청을 거절했습니다: " + String(answer.error).slice(0, 100)];
    throw problem(code, message);
}

/** Every page of a list, at most `pages`. `more` says that something was left out. */
export async function all(settings, method, input, field, { signal, pages = 5 } = {}) {
    const found = [];
    let cursor;
    for (let page = 0; page < pages; page++) {
        const answer = await ask(settings, method, { limit: 200, ...input, cursor }, { signal });
        found.push(...(answer[field] ?? []));
        cursor = answer.response_metadata?.next_cursor || undefined;
        if (!cursor) return { found, more: false };
    }
    return { found, more: true };
}

/** Text of other people cannot become a mention or a hidden link. */
export const escape = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const unescape = text => text.replace(/<([^<>|]*)\|([^<>]*)>/g, "$2 ($1)").replace(/<(https?:[^<>|]*)>/g, "$1").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

/** What a block says. Alerts often have no other text. */
function said(block) {
    if (!block || typeof block !== "object") return [];
    if (Array.isArray(block)) return block.flatMap(said);
    if (block.type === "rich_text_section" || block.type === "rich_text_preformatted" || block.type === "rich_text_quote")
        return [(block.elements ?? []).map(e => e.text ?? e.url ?? (e.name ? ":" + e.name + ":" : "")).join("")];
    if (typeof block.text === "string") return [block.text];
    return [block.text, block.fields, block.elements].flatMap(said);
}
/** Everything a message says as plain text, and the named fields of an alert. */
export function readable(message) {
    const parts = [message.text], fields = {};
    for (const a of message.attachments ?? []) {
        parts.push(a.pretext, a.title, a.title_link, a.text);
        for (const { title, value } of a.fields ?? []) {
            if (title && typeof value === "string" && Object.keys(fields).length < 50) fields[unescape(title).slice(0, 100)] = unescape(value).slice(0, 1000);
            parts.push([title, value].filter(Boolean).join(": "));
        }
        parts.push(...said(a.blocks));
        if (!a.text && !a.title && !a.blocks) parts.push(a.fallback);
    }
    // Slack repeats the blocks of an ordinary message in its text.
    if (!message.text) parts.push(...said(message.blocks));
    const text = unescape(parts.filter(p => typeof p === "string" && p.trim()).join("\n")).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
    return { text: text.length > 15000 ? text.slice(0, 15000) + "\n(뒤는 줄였습니다)" : text, fields };
}
/** Who wrote it: IDs of the person, the bot and its app. */
export const authors = m => [m.user, m.bot_id, m.app_id, m.bot_profile?.app_id].filter(Boolean);
export const linkTo = (workspace, channel, ts) => new URL("/archives/" + channel + "/p" + ts.replace(".", ""), workspace).href;
