/** The page itself. Everything visible is built by web/app, so no data is ever written into HTML. */
export const pageHtml = (path: string, nonce: string, build: string) => `<!doctype html><html lang="ko" data-build="${build}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>CCC</title>
<link rel="stylesheet" href="${path}/app.css"><body><noscript>CCC를 사용하려면 JavaScript를 켜 주세요.</noscript>
<script type="module" nonce="${nonce}" src="${path}/app.js"></script></body></html>`;
