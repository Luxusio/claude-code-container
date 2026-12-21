/** Names without anything private, so loading a part of the page tells nobody the address. */
export const assetPath = "/assets/";

/** The page itself. Everything visible is built by web/app, so no data is ever written into HTML.
 *  `key` lets this page find the next server. The page removes it from the document when it starts. */
export function pageHtml(key: string, nonce: string, build: string, integrity: ReadonlyMap<string,string>) {
    const parts = Object.fromEntries([...integrity].filter(([name]) => name.endsWith(".js")).map(([name,hash]) => [assetPath + name,hash]));
    return `<!doctype html><html lang="ko" data-build="${build}" data-key="${key}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>CCC</title>
<link rel="stylesheet" href="${assetPath}app.css" integrity="${integrity.get("app.css")}"><body><noscript>CCC를 사용하려면 JavaScript를 켜 주세요.</noscript>
<script type="importmap" nonce="${nonce}">${JSON.stringify({integrity:parts})}</script>
<script type="module" nonce="${nonce}" src="${assetPath}app.js" integrity="${integrity.get("app.js")}"></script></body></html>`;
}
/** For a bookmark or tab from an earlier server. */
export const expiredHtml = `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CCC · 지난 링크</title>
<body style="font:14px/1.6 system-ui;max-width:560px;margin:15vh auto;padding:0 20px"><h1 style="font-size:19px">지난 링크입니다</h1>
<p>CCC 서버를 다시 시작하면 링크가 바뀝니다. 터미널에서 <code>ccc agent serve</code>를 실행하면 현재 링크가 나옵니다. 열려 있던 세션은 계속 실행 중일 수 있습니다.</p></body></html>`;
