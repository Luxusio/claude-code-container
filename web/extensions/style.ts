/** Inside the module, so the panel does not depend on how the page bundles style sheets. */
export const style = `
.ext{display:grid;gap:14px;padding:14px;max-width:760px;overflow-wrap:anywhere}
.ext>div{display:grid;gap:12px}
.ext p{margin:0}
.ext small,.ext-note{color:var(--muted,#9a9aa2);font-size:12px}
.ext button{background:#303033;border:1px solid var(--border,#414144);border-radius:5px;padding:4px 10px;white-space:nowrap}
.ext button:hover:enabled{background:#444448}
.ext button:disabled{opacity:.5}
.ext .ext-main{background:#2d5fa8;border-color:#2d5fa8}
.ext input:not([type=checkbox]),.ext select{flex:1;min-width:120px;background:#1b1c1f;color:inherit;border:1px solid var(--border,#414144);border-radius:5px;padding:5px 8px;font:inherit}
.ext article,.ext-add details{border:1px solid var(--border,#414144);border-radius:8px;padding:12px;display:grid;gap:9px}
.ext article details{padding:0}
.ext-add details:not([open]){gap:0}
.ext header{padding:0;border:0;background:none;height:auto;min-height:0;display:flex;gap:8px;align-items:center}
.ext header .ext-state{margin-left:auto;font-size:12px;color:var(--muted,#9a9aa2)}
.ext header .ext-running{color:#7ecb8f}
.ext header .ext-state:is(.ext-review,.ext-failed){color:#f0b866}
.ext-row{display:flex;flex-wrap:wrap;gap:7px;align-items:center}
.ext form{display:grid;gap:6px;margin-top:10px}
.ext label{display:grid;gap:4px}
.ext-settings button[type=submit]{justify-self:start}
div.ext-review,.ext-problem,.ext-package{display:grid;gap:7px;padding:10px;border-radius:6px;background:#26292f}
.ext-problem{background:#35282a}
.ext ul{margin:0;padding-left:18px}
.ext em{font-style:normal;color:#f0b866}
.ext .ext-versions{list-style:none;padding:0;display:grid;gap:6px}
.ext-versions li{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.ext .ext-files{max-height:220px;overflow:auto;font-size:12px}
.ext pre{max-height:180px;overflow:auto;font-size:12px;white-space:pre-wrap;margin:6px 0 0}
`;
