import { readFile } from "node:fs/promises";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { Unfit } from "../../ports/index.js";

/** Asks the emulator at this port itself, such as for its folder or to end. Who may do that knows the word that the emulator keeps for its user. */
export async function ask(port: number, command: string, limit = 5000): Promise<string> {
    const socket = connect(port,"127.0.0.1");
    let said = "", over = false, more = () => undefined as void;
    socket.on("data",data => { said += data.toString("utf8"); more(); }).on("error",() => undefined).on("close",() => { over = true; more(); });
    const timer = setTimeout(() => { socket.destroy(); },limit);
    const answer = async () => {
        for (;;) {
            const end = /^(OK|KO:?[^\n]*)\r?\n/m.exec(said);
            if (end) {
                const text = said.slice(0,end.index).replaceAll("\r","").trim();
                said = said.slice(end.index + end[0].length);
                if (end[1].startsWith("KO")) throw new Unfit("The emulator refused: " + end[1].slice(0,300));
                return text;
            }
            if (over) throw new Unfit("The emulator does not answer.");
            await new Promise<void>(done => { more = done; });
        }
    };
    try {
        const greeting = await answer();
        if (/authentication/i.test(greeting)) {
            socket.write("auth " + (await readFile(join(homedir(),".emulator_console_auth_token"),"utf8").catch(() => "")).trim() + "\r\n");
            await answer();
        }
        socket.write(command + "\r\n");
        // The emulator does not say goodbye.
        return command === "kill" ? "" : await answer();
    } finally { clearTimeout(timer); socket.end(); }
}
