import { Menu, shell, clipboard, type BrowserWindow, type MenuItemConstructorOptions } from "electron";

/** Without a menu macOS has no Cmd+C and Cmd+V. On Windows there is none, because its keys, such as Ctrl+C, Ctrl+R and
 *  Ctrl+W, belong to the terminal. The page lets Chromium copy and paste where the user expects it. */
export function applicationMenu(name: string, act: {quit(): void; open(): void; server(): void; log(): void}) {
    if (process.platform !== "darwin") return void Menu.setApplicationMenu(null);
    const line = {type:"separator"} as const;
    Menu.setApplicationMenu(Menu.buildFromTemplate([
        {label:name,submenu:[
            {role:"about",label:name + "에 관하여"},line,
            {label:"서버 다시 연결",click:act.server},{label:"서버 기록 보기",click:act.log},line,
            {role:"hide",label:name + " 가리기"},{role:"hideOthers",label:"기타 가리기"},{role:"unhide",label:"모두 보기"},line,
            {label:name + " 종료",accelerator:"Cmd+Q",click:act.quit},
        ]},
        {label:"편집",submenu:[
            {role:"undo",label:"실행 취소"},{role:"redo",label:"실행 복귀"},line,
            {role:"cut",label:"오려두기"},{role:"copy",label:"복사"},{role:"paste",label:"붙여넣기"},{role:"selectAll",label:"모두 선택"},
        ]},
        {label:"보기",submenu:[
            {role:"reload",label:"새로고침"},line,
            {role:"resetZoom",label:"실제 크기"},{role:"zoomIn",label:"확대"},{role:"zoomOut",label:"축소"},line,
            {role:"togglefullscreen",label:"전체 화면"},{role:"toggleDevTools",label:"개발자 도구"},
        ]},
        {role:"windowMenu",label:"윈도우",submenu:[
            {label:"CCC 창 열기",accelerator:"Cmd+N",click:act.open},{role:"minimize",label:"최소화"},{role:"close",label:"창 닫기"},line,{role:"front",label:"모두 앞으로 가져오기"},
        ]},
    ]));
}

const levels = {min:-3,max:5};
/** On macOS the menu has the keys for the size. Here Ctrl with +, - and 0 or the wheel change it, as in every browser. */
export function zoom(window: BrowserWindow, first: number, changed: () => void) {
    const page = window.webContents;
    function set(level: number) { page.setZoomLevel(Math.max(levels.min,Math.min(levels.max,level))); changed(); }
    page.on("did-finish-load",() => set(first));
    page.on("zoom-changed",(_event,direction) => { first = page.getZoomLevel() + (direction === "in" ? 0.5 : -0.5); set(first); });
    if (process.platform === "darwin") return;
    page.on("before-input-event",(event,{type,control,alt,meta,key}) => {
        const step = {"+":0.5,"=":0.5,"-":-0.5,"0":0}[key];
        if (type !== "keyDown" || !control || alt || meta || step === undefined) return;
        event.preventDefault();
        first = step ? page.getZoomLevel() + step : 0;
        set(first);
    });
}

/** Electron shows nothing on a right click. A click that the page answers itself does not arrive here. */
export function contextMenu(window: BrowserWindow, log: () => void) {
    window.webContents.on("context-menu",(_event,{linkURL,selectionText,isEditable,editFlags}) => {
        const items: MenuItemConstructorOptions[] = [];
        if (/^https?:/.test(linkURL)) items.push({label:"브라우저에서 열기",click:() => void shell.openExternal(linkURL)},{label:"링크 복사",click:() => clipboard.writeText(linkURL)});
        if (isEditable) items.push({role:"cut",label:"오려두기",enabled:editFlags.canCut});
        if (isEditable || selectionText.trim()) items.push({role:"copy",label:"복사",enabled:editFlags.canCopy});
        if (isEditable) items.push({role:"paste",label:"붙여넣기",enabled:editFlags.canPaste});
        // Without a menu bar this is the only place for them.
        if (!items.length && process.platform !== "darwin") items.push({role:"reload",label:"새로고침"},{role:"zoomIn",label:"확대"},{role:"zoomOut",label:"축소"},{role:"resetZoom",label:"실제 크기"},
            {type:"separator"},{label:"서버 기록 보기",click:log});
        if (items.length) Menu.buildFromTemplate(items).popup({window});
    });
}
