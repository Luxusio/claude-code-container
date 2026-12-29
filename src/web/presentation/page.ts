/** Names without anything private, so loading a part of the page tells nobody the address. */
export const assetPath = "/assets/";

/** Before the first paint, so the page never shows the other theme for a moment. web/app/theme.ts takes over from here. */
export const themeScript = `document.documentElement.dataset.theme=(t=>t==="dark"||t==="light"?t`
    + `:matchMedia("(prefers-color-scheme:light)").matches?"light":"dark")`
    + `((()=>{try{return localStorage.getItem("ccc-theme")}catch{}})())`;

/** The page itself. Everything visible is built by web/app, so no data is ever written into HTML.
 *  `automation`: whether this server offers automations and the services they work with (`web/app/offered.ts`).
 *  `seen`: another computer shows this page in a frame of its own CCC, which has the side bar.
 *  `key` lets this page find the next server. The page removes it from the document when it starts. */
export function pageHtml(key: string, nonce: string, build: string, integrity: ReadonlyMap<string,string>, automation = true, seen?: {views: string; around: string[]}) {
    const parts = Object.fromEntries([...integrity].filter(([name]) => name.endsWith(".js")).map(([name,hash]) => [assetPath + name,hash]));
    return `<!doctype html><html lang="ko" data-build="${build}" data-key="${key}"${automation ? "" : ' data-automation="off"'}${seen ? ` data-within="${seen.around.join(" ")}" data-views="${seen.views}"` : ""}><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>CCC</title>
<script nonce="${nonce}">${themeScript}</script>
<link rel="stylesheet" href="${assetPath}app.css" integrity="${integrity.get("app.css")}"><body><noscript>CCC를 사용하려면 JavaScript를 켜 주세요.</noscript>
<script type="importmap" nonce="${nonce}">${JSON.stringify({integrity:parts})}</script>
<script type="module" nonce="${nonce}" src="${assetPath}app.js" integrity="${integrity.get("app.js")}"></script></body></html>`;
}
/** A page without anything of the user. `command`: what helps in a terminal. */
const notice = (title: string, text: string, command: string) => `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CCC</title>
<style>:root{color-scheme:light dark}</style>
<body style="font:14px/1.6 system-ui;max-width:560px;margin:15vh auto;padding:0 20px"><h1 style="font-size:19px">${title}</h1>
${text}
<pre style="user-select:all;padding:10px 12px;border:1px solid #8886;border-radius:6px;white-space:pre-wrap">${command}</pre></body></html>`;
/** For a bookmark or tab from an earlier server, and for the address without a path. Tells nobody the current link. */
export const linkHtml = notice("CCC 링크를 새로 열어 주세요",`<p>CCC 서버는 실행 중입니다. 서버를 시작할 때마다 링크가 바뀌므로 북마크나 이전 링크로는 열 수 없습니다.</p>
<p>터미널에서 아래 명령을 다시 실행하고, 출력된 링크를 여세요. 서버와 열려 있던 세션은 그대로 유지됩니다. 실행한 폴더는 프로젝트로 추가되고, 홈 폴더는 추가되지 않습니다.</p>`,"ccc agent serve");
/** For another name or port than the one of the link, as after `ssh -L` with a port of one's own choice. */
export const placeHtml = (port: number) => notice("이 주소로는 CCC를 열 수 없습니다",`<p>CCC는 터미널에 출력된 링크 그대로만 열립니다. 127.0.0.1을 localhost 같은 다른 이름으로 바꾸거나 포트 번호를 바꾸면 열리지 않습니다.</p>
<p>ssh로 접속한 컴퓨터의 CCC라면, 지금 쓰는 컴퓨터의 터미널에서 아래 명령으로 같은 포트 번호를 연결하세요. 사용자와 서버는 접속할 때 쓰는 것으로 바꾸고, 연결된 동안 출력된 링크를 그대로 여세요.</p>`,
    `ssh -N -L ${port}:127.0.0.1:${port} 사용자@서버`);
