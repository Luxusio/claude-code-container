// Draws icon.icns and icon.ico from icon.svg. Needed only after the picture changed: node_modules/.bin/electron build/icons.mjs
import { app, BrowserWindow } from "electron";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const here = import.meta.dirname, svg = readFileSync(join(here,"icon.svg"),"utf8");
app.whenReady().then(async () => {
    const window = new BrowserWindow({show:false,width:100,height:100,webPreferences:{offscreen:true}});
    await window.loadURL("data:text/html,<canvas>");
    async function png(size) {
        const url = await window.webContents.executeJavaScript(`new Promise((done,fail) => { const image = new Image(); image.onerror = fail; image.onload = () => {
            const canvas = document.createElement("canvas"); canvas.width = canvas.height = ${size};
            canvas.getContext("2d").drawImage(image,0,0,${size},${size}); done(canvas.toDataURL("image/png")); };
            image.src = "data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}"; })`);
        return Buffer.from(url.split(",")[1],"base64");
    }
    const work = mkdtempSync(join(tmpdir(),"ccc-icon-")), set = join(work,"icon.iconset");
    mkdirSync(set);
    for (const size of [16,32,128,256,512]) for (const scale of [1,2])
        writeFileSync(join(set,`icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`),await png(size * scale));
    execFileSync("iconutil",["-c","icns","-o",join(here,"icon.icns"),set]);
    const sizes = [16,24,32,48,64,128,256], images = await Promise.all(sizes.map(png));
    const head = Buffer.alloc(6 + 16 * sizes.length);
    head.writeUInt16LE(1,2);
    head.writeUInt16LE(sizes.length,4);
    let offset = head.length;
    sizes.forEach((size,i) => {
        const at = 6 + 16 * i;
        head.writeUInt8(size % 256,at);
        head.writeUInt8(size % 256,at + 1);
        head.writeUInt16LE(1,at + 4);
        head.writeUInt16LE(32,at + 6);
        head.writeUInt32LE(images[i].length,at + 8);
        head.writeUInt32LE(offset,at + 12);
        offset += images[i].length;
    });
    writeFileSync(join(here,"icon.ico"),Buffer.concat([head,...images]));
    writeFileSync(process.env.PREVIEW ?? join(work,"preview.png"),await png(256));
    rmSync(work,{recursive:true,force:true});
    app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
