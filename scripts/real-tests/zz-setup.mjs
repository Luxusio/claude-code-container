// For the machine with Android: the app to test in the project, and for trial 4 an emulator that stands in for the phone of the user.
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
export let phone;
export default async ({home,root,env}) => {
    const {buildApp} = await import("./zz-todo.mjs");
    copyFileSync(buildApp(join(home,"build")),join(root,"todo.apk"));
    if (!process.env.PHONE) return;
    const own = join(home,"phone-home"); mkdirSync(own);
    Object.assign(process.env,{HOME:own,USERPROFILE:own,CCC_TEST_HOME:own});
    const {emulator} = await import("../../dist/borrow/adapters/android/emulator.js"), {findSdk} = await import("../../dist/borrow/adapters/android/sdk.js");
    phone = await emulator.start(findSdk(),() => console.log("phone gone"));
    await phone.link.shell("settings put system screen_off_timeout 600000; pm grant com.google.android.apps.messaging android.permission.SEND_SMS; true",60_000,true);
    env.PHONE_PORT = String(phone.port + 1);
    const usb = new URL("../../dist/borrow/adapters/android/usb.js",import.meta.url);
    writeFileSync(usb,`import { leadPhone } from "./lent.js"; import { byPort, linkTo } from "./link.js"; const port = Number(process.env.PHONE_PORT);
export const phones = {serials:async () => ["EMU1"],meet:async () => ({name:"Pixel 8"}),start:async (_s,may,owns,gone) => { const link = await linkTo(byPort(port),{gone}); try { return await leadPhone(link,may,owns); } catch (e) { await link.close(); throw e; } }};`);
};
