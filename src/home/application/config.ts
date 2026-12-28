import type { CccConfigPorts } from "../ports/config.js";
import { CccError } from "../../failure/domain/index.js";

export function createCccConfig(ports: CccConfigPorts) {
    function read(): Record<string, unknown> {
        const file = ports.resolveConfigPath();
        if (!ports.fileExists(file)) return {};
        try {
            const parsed = JSON.parse(ports.readText(file));
            return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
        } catch {
            return {};
        }
    }

    /**
     * Read-modify-write config.json atomically, one after another for every caller. An unparseable file is never
     * overwritten: the update throws and the file stays as it is.
     */
    function update(mutate: (config: Record<string, unknown>) => void): undefined {
        const file = ports.resolveConfigPath();
        ports.createDirectory(ports.resolveHomePath(), { recursive: true, mode: 0o700 });
        ports.exclusively(file, () => change(file, mutate));
        return undefined;
    }

    function change(file: string, mutate: (config: Record<string, unknown>) => void): void {
        let config: Record<string, unknown> = {};
        if (ports.fileExists(file)) {
            let parsed: unknown;
            try {
                parsed = JSON.parse(ports.readText(file));
            } catch {
                parsed = null;
            }
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                throw new CccError("state-unreadable", `${file} is not a valid JSON object; fix or remove it`);
            }
            config = parsed as Record<string, unknown>;
        }
        mutate(config);
        const temp = `${file}.${ports.processId()}.tmp`;
        ports.writeText(temp, JSON.stringify(config, null, 2), { mode: 0o600 });
        ports.replaceFile(temp, file);
    }

    return { read, update };
}
