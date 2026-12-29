import { CONTAINER_SHAPE } from "../container/domain/container-fitness.js";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { spawnSync } from "child_process";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
    buildDockerRunArgs,
    type DockerRunArgsOptions,
} from "../docker.js";

import { getIdentityLabels, getIdentityMiseVolumeName, getIdentityCodexPackagesVolumeName } from "../container-identity.js";
import { dockerNote } from "../docker-access.js";
import { _resetRuntimeCacheForTest, _setRuntimeInfoForTest } from "../container-runtime.js";

beforeEach(() => {
    _resetRuntimeCacheForTest();
    _setRuntimeInfoForTest({runtime: "docker"});
    vi.stubEnv("container", undefined);
});
afterEach(() => { _resetRuntimeCacheForTest(); vi.unstubAllEnvs(); });

// Factory for default options — every test overrides only what it needs
function makeOpts(
    overrides: Partial<DockerRunArgsOptions> = {},
): DockerRunArgsOptions {
    return {
        containerName: "ccc-myproject-abc123",
        fullPath: "/home/user/myproject",
        projectMountPath: "/project/myproject-abc123",
        projectMountIdentity: "project-identity-digest",
        credentialMounts: [
            { hostPath: "/home/user/.ccc/claude", containerPath: "/home/ccc/.claude" },
            { hostPath: "/home/user/.claude/ide", containerPath: "/home/ccc/.claude/ide" },
        ],
        gitIdentityMounts: [],
        claudeJsonFile: "/home/user/.ccc/claude.json",
        miseVolumeName: "ccc-mise-cache",
        pidsLimit: "-1",
        imageName: "ccc",
        hostSshDir: null,
        sshAgentSocket: null,
        ...overrides,
    };
}

// ---------------------------------------------------------------------------
// Helper: extract all volume mount strings from args
// docker run ... -v <mount> ... → collects every <mount> after "-v"
// ---------------------------------------------------------------------------
it("preserves duplicate mounts and hostile values as separate native argv", () => {
    const hostile = "/project/space 'quote' $HOME `touch nope`; suffix";
    const options = makeOpts({ fullPath: hostile, projectMountPath: hostile,
        credentialMounts: [{ hostPath: "/duplicate", containerPath: "/target" }, { hostPath: "/duplicate", containerPath: "/target" }],
        extraMounts: [{ hostPath: "/last", containerPath: "/target" }], imageName: "image; literal" });
    const args = buildDockerRunArgs(options);
    expect(extractVolumeMounts(args).slice(0, 3)).toEqual([hostile + ":" + hostile, "/duplicate:/target", "/duplicate:/target"]);
    // Trust belongs to a command that the user starts, not to the container. Otherwise every setup step runs code of the project.
    expect(args.join(" ")).not.toContain("MISE_");
    expect(args).toContain("ccc.project.path=" + hostile);
    expect(args.at(-1)).toBe("image; literal");
    expect(extractVolumeMounts(args).at(-1)).toBe("/last:/target");
    args.push("caller mutation");
    expect(buildDockerRunArgs(options).at(-1)).toBe("image; literal");
});

function extractVolumeMounts(args: string[]): string[] {
    const mounts: string[] = [];
    for (let i = 0; i < args.length; i++) {
        if (args[i] === "-v" && i + 1 < args.length) {
            mounts.push(args[i + 1]);
        }
    }
    return mounts;
}

// ---------------------------------------------------------------------------
// Helper: extract all environment variables from args
// docker run ... -e <KEY=VALUE> ... → collects every value after "-e"
// ---------------------------------------------------------------------------
function extractEnvVars(args: string[]): Record<string, string> {
    const envs: Record<string, string> = {};
    for (let i = 0; i < args.length; i++) {
        if (args[i] === "-e" && i + 1 < args.length) {
            const eqIdx = args[i + 1].indexOf("=");
            if (eqIdx > 0) {
                envs[args[i + 1].slice(0, eqIdx)] = args[i + 1].slice(
                    eqIdx + 1,
                );
            }
        }
    }
    return envs;
}

// ---------------------------------------------------------------------------
// Helper: extract all container labels from args
// docker run ... --label <KEY=VALUE> ... → collects every value after "--label"
// ---------------------------------------------------------------------------
function extractLabels(args: string[]): Record<string, string> {
    const labels: Record<string, string> = {};
    for (let i = 0; i < args.length; i++) {
        if (args[i] === "--label" && i + 1 < args.length) {
            const eqIdx = args[i + 1].indexOf("=");
            if (eqIdx > 0) {
                labels[args[i + 1].slice(0, eqIdx)] = args[i + 1].slice(eqIdx + 1);
            }
        }
    }
    return labels;
}

describe("Docker daemon-side socket source", () => {
    afterEach(() => _resetRuntimeCacheForTest());
    it("uses the configured daemon path even when the path is absent on the client", () => {
        const source = "/ccc-absent-client/daemon/docker.sock";
        _setRuntimeInfoForTest({ runtime: "docker", dockerDesktop: false, remote: true, socketPath: source });
        expect(extractVolumeMounts(buildDockerRunArgs({ ...makeOpts(), managerSocket: true }))).toContain(`${source}:/var/run/docker.sock`);
    });
    it("retains the Docker daemon default when no source is configured", () => {
        _setRuntimeInfoForTest({ runtime: "docker", socketPath: null });
        expect(extractVolumeMounts(buildDockerRunArgs({ ...makeOpts(), managerSocket: true }))).toContain("/var/run/docker.sock:/var/run/docker.sock");
    });
    it("retains Podman's existing fallback when its configured client socket is absent", () => {
        _setRuntimeInfoForTest({ runtime: "podman", socketPath: "/ccc-absent-client/podman.sock" });
        expect(extractVolumeMounts(buildDockerRunArgs({ ...makeOpts(), managerSocket: true }))).toContain("/var/run/docker.sock:/var/run/docker.sock");
    });
    it("omits the manager socket by default", () => {
        expect(extractVolumeMounts(buildDockerRunArgs(makeOpts())).some(m => m.endsWith(":/var/run/docker.sock"))).toBe(false);
    });
});

// ===========================================================================
// 1. SSH mount — core feature tests
// ===========================================================================
describe("buildDockerRunArgs — SSH mount", () => {
    it("includes SSH mount when hostSshDir is provided", () => {
        const args = buildDockerRunArgs(
            makeOpts({ hostSshDir: "/home/user/.ssh" }),
        );
        const mounts = extractVolumeMounts(args);
        expect(mounts).toContain("/home/user/.ssh:/home/ccc/.ssh:ro");
    });

    it("omits SSH mount when hostSshDir is null", () => {
        const args = buildDockerRunArgs(makeOpts({ hostSshDir: null }));
        const mounts = extractVolumeMounts(args);
        const sshMount = mounts.find((m) => m.includes(".ssh"));
        expect(sshMount).toBeUndefined();
    });

    it("mounts SSH as read-only (:ro)", () => {
        const args = buildDockerRunArgs(
            makeOpts({ hostSshDir: "/home/user/.ssh" }),
        );
        const mounts = extractVolumeMounts(args);
        const sshMount = mounts.find((m) => m.includes(".ssh"));
        expect(sshMount).toBeDefined();
        expect(sshMount!.endsWith(":ro")).toBe(true);
    });

    it("maps host SSH dir to /home/ccc/.ssh in container", () => {
        const hostPath = "/Users/dev/.ssh";
        const args = buildDockerRunArgs(
            makeOpts({ hostSshDir: hostPath }),
        );
        const mounts = extractVolumeMounts(args);
        const sshMount = mounts.find((m) => m.includes(".ssh"));
        expect(sshMount).toBe(`${hostPath}:/home/ccc/.ssh:ro`);
    });

    it("SSH mount appears before image name (last arg)", () => {
        const args = buildDockerRunArgs(
            makeOpts({ hostSshDir: "/home/user/.ssh" }),
        );
        const sshIdx = args.indexOf("/home/user/.ssh:/home/ccc/.ssh:ro");
        const imageIdx = args.lastIndexOf("ccc");
        // -v flag is one before the mount string
        expect(sshIdx).toBeGreaterThan(0);
        expect(sshIdx).toBeLessThan(imageIdx);
    });

    it("handles SSH paths with spaces", () => {
        const hostPath = "/Users/my user/.ssh";
        const args = buildDockerRunArgs(
            makeOpts({ hostSshDir: hostPath }),
        );
        const mounts = extractVolumeMounts(args);
        expect(mounts).toContain(`${hostPath}:/home/ccc/.ssh:ro`);
    });
});

// ===========================================================================
// 1b. SSH GIT_SSH_COMMAND — environment variable for SSH key resolution
// ===========================================================================
describe("buildDockerRunArgs — GIT_SSH_COMMAND", () => {
    it("sets GIT_SSH_COMMAND when SSH dir is provided", () => {
        const args = buildDockerRunArgs(
            makeOpts({ hostSshDir: "/home/user/.ssh" }),
        );
        const envs = extractEnvVars(args);
        expect(envs.GIT_SSH_COMMAND).toBeDefined();
    });

    it("does not set GIT_SSH_COMMAND when SSH dir is null", () => {
        const args = buildDockerRunArgs(makeOpts({ hostSshDir: null }));
        const envs = extractEnvVars(args);
        expect(envs.GIT_SSH_COMMAND).toBeUndefined();
    });

    it("uses StrictHostKeyChecking=accept-new", () => {
        const args = buildDockerRunArgs(
            makeOpts({ hostSshDir: "/home/user/.ssh" }),
        );
        const envs = extractEnvVars(args);
        expect(envs.GIT_SSH_COMMAND).toContain(
            "StrictHostKeyChecking=accept-new",
        );
    });

    it("uses /tmp/.ssh-copy/known_hosts as UserKnownHostsFile", () => {
        const args = buildDockerRunArgs(
            makeOpts({ hostSshDir: "/home/user/.ssh" }),
        );
        const envs = extractEnvVars(args);
        expect(envs.GIT_SSH_COMMAND).toContain(
            "UserKnownHostsFile=/tmp/.ssh-copy/known_hosts",
        );
    });

    it("references /tmp/.ssh-copy identity files for UID mismatch fix", () => {
        const args = buildDockerRunArgs(
            makeOpts({ hostSshDir: "/home/user/.ssh" }),
        );
        const envs = extractEnvVars(args);
        const root = mkdtempSync(join(tmpdir(), "ccc-ssh-command-"));
        try {
            writeFileSync(join(root, "id_ed25519"), "key");
            // Git runs it in a shell too.
            const command = envs.GIT_SSH_COMMAND.replaceAll("/tmp/.ssh-copy", ".").replace(/^ssh /, "printf '%s\\n' ");
            const named = spawnSync("sh", ["-c", command], { cwd: root, encoding: "utf-8" }).stdout.split("\n");
            // ssh complains about every key that is named and not there.
            expect(named.filter(argument => argument.startsWith("IdentityFile="))).toEqual(["IdentityFile=./id_ed25519"]);
        } finally { rmSync(root, { recursive: true, force: true }); }
    });

    it("GIT_SSH_COMMAND env appears before image name", () => {
        const args = buildDockerRunArgs(
            makeOpts({ hostSshDir: "/home/user/.ssh" }),
        );
        const envIdx = args.findIndex(
            (a) => a.startsWith("GIT_SSH_COMMAND="),
        );
        const imageIdx = args.lastIndexOf("ccc");
        expect(envIdx).toBeGreaterThan(0);
        expect(envIdx).toBeLessThan(imageIdx);
    });
});

// ===========================================================================
// 1b.1 Git identity mounts — host git config forwarding
// ===========================================================================
describe("buildDockerRunArgs — git identity mounts", () => {
    it("does not mount host ~/.gitconfig directly into the container", () => {
        // The CLI copies ~/.gitconfig into the running container. A direct
        // single-file bind mount is not portable and breaks git's atomic
        // rewrite path when mounted at /home/ccc/.gitconfig.
        const args = buildDockerRunArgs(
            makeOpts({
                gitIdentityMounts: [],
            }),
        );
        const mounts = extractVolumeMounts(args);
        expect(mounts.find((m) => m.includes(".gitconfig"))).toBeUndefined();
        expect(mounts.find((m) => m.endsWith(":/home/ccc/.gitconfig:ro"))).toBeUndefined();
    });

    it("mounts host ~/.config/git read-only when supplied", () => {
        const args = buildDockerRunArgs(
            makeOpts({
                gitIdentityMounts: [
                    { hostPath: "/home/user/.config/git", containerPath: "/home/ccc/.config/git" },
                ],
            }),
        );
        const mounts = extractVolumeMounts(args);
        expect(mounts).toContain("/home/user/.config/git:/home/ccc/.config/git:ro");
    });

    it("omits git identity mounts when none are supplied", () => {
        const args = buildDockerRunArgs(makeOpts());
        const mounts = extractVolumeMounts(args);
        expect(mounts.find((m) => m.includes(".gitconfig"))).toBeUndefined();
        expect(mounts.find((m) => m.includes(".config/git"))).toBeUndefined();
    });
});

// ===========================================================================
// 1c. SSH Agent socket — forwarding tests
// ===========================================================================
describe("buildDockerRunArgs — SSH agent socket", () => {
    it("mounts agent socket when sshAgentSocket is provided", () => {
        const args = buildDockerRunArgs(
            makeOpts({ sshAgentSocket: "/tmp/ssh-XXXX/agent.1234" }),
        );
        const mounts = extractVolumeMounts(args);
        expect(mounts).toContain(
            "/tmp/ssh-XXXX/agent.1234:/tmp/ssh-agent.sock",
        );
    });

    it("omits agent socket when sshAgentSocket is null", () => {
        const args = buildDockerRunArgs(makeOpts({ sshAgentSocket: null }));
        const mounts = extractVolumeMounts(args);
        const agentMount = mounts.find((m) => m.includes("ssh-agent.sock"));
        expect(agentMount).toBeUndefined();
    });

    it("sets SSH_AUTH_SOCK env to /tmp/ssh-agent.sock", () => {
        const args = buildDockerRunArgs(
            makeOpts({ sshAgentSocket: "/tmp/ssh-XXXX/agent.1234" }),
        );
        const envs = extractEnvVars(args);
        expect(envs.SSH_AUTH_SOCK).toBe("/tmp/ssh-agent.sock");
    });

    it("does not set SSH_AUTH_SOCK when no agent socket", () => {
        const args = buildDockerRunArgs(makeOpts({ sshAgentSocket: null }));
        const envs = extractEnvVars(args);
        expect(envs.SSH_AUTH_SOCK).toBeUndefined();
    });

    it("works with macOS Docker Desktop socket path", () => {
        const args = buildDockerRunArgs(
            makeOpts({
                sshAgentSocket: "/run/host-services/ssh-auth.sock",
            }),
        );
        const mounts = extractVolumeMounts(args);
        expect(mounts).toContain(
            "/run/host-services/ssh-auth.sock:/tmp/ssh-agent.sock",
        );
        const envs = extractEnvVars(args);
        expect(envs.SSH_AUTH_SOCK).toBe("/tmp/ssh-agent.sock");
    });

    it("can coexist with SSH key mount", () => {
        const args = buildDockerRunArgs(
            makeOpts({
                hostSshDir: "/home/user/.ssh",
                sshAgentSocket: "/tmp/ssh-XXXX/agent.1234",
            }),
        );
        const mounts = extractVolumeMounts(args);
        expect(mounts).toContain("/home/user/.ssh:/home/ccc/.ssh:ro");
        expect(mounts).toContain(
            "/tmp/ssh-XXXX/agent.1234:/tmp/ssh-agent.sock",
        );
        const envs = extractEnvVars(args);
        expect(envs.SSH_AUTH_SOCK).toBe("/tmp/ssh-agent.sock");
        expect(envs.GIT_SSH_COMMAND).toBeDefined();
    });

    it("agent socket mount appears before image name", () => {
        const args = buildDockerRunArgs(
            makeOpts({ sshAgentSocket: "/tmp/ssh-XXXX/agent.1234" }),
        );
        const mountIdx = args.indexOf(
            "/tmp/ssh-XXXX/agent.1234:/tmp/ssh-agent.sock",
        );
        const imageIdx = args.lastIndexOf("ccc");
        expect(mountIdx).toBeGreaterThan(0);
        expect(mountIdx).toBeLessThan(imageIdx);
    });
});

// ===========================================================================
// 2. Structural integrity — args format
// ===========================================================================
describe("buildDockerRunArgs — structure", () => {
    it("starts with 'run' and '-d'", () => {
        const args = buildDockerRunArgs(makeOpts());
        expect(args[0]).toBe("run");
        expect(args[1]).toBe("-d");
    });

    it("image name is always the last argument", () => {
        // Without SSH
        const args1 = buildDockerRunArgs(makeOpts());
        expect(args1[args1.length - 1]).toBe("ccc");

        // With SSH
        const args2 = buildDockerRunArgs(
            makeOpts({ hostSshDir: "/home/user/.ssh" }),
        );
        expect(args2[args2.length - 1]).toBe("ccc");
    });

    it("contains --name with container name", () => {
        const args = buildDockerRunArgs(
            makeOpts({ containerName: "ccc-test-123456789012" }),
        );
        const nameIdx = args.indexOf("--name");
        expect(nameIdx).not.toBe(-1);
        expect(args[nameIdx + 1]).toBe("ccc-test-123456789012");
    });

    it("joins the isolated network instead of the host network", () => {
        const args = buildDockerRunArgs(makeOpts({ isolatedNetwork: "ccc-isolated" }));
        expect(args.filter(arg => arg === "--network")).toHaveLength(1);
        expect(args[args.indexOf("--network") + 1]).toBe("ccc-isolated");
        expect(args).toContain("CCC_LIVE_WEB=1");
        expect(buildDockerRunArgs(makeOpts())).not.toContain("CCC_LIVE_WEB=1");
    });

    it("contains --network host", () => {
        const args = buildDockerRunArgs(makeOpts());
        const netIdx = args.indexOf("--network");
        expect(netIdx).not.toBe(-1);
        expect(args[netIdx + 1]).toBe("host");
    });

    it("contains --security-opt seccomp=unconfined", () => {
        const args = buildDockerRunArgs(makeOpts());
        const secIdx = args.indexOf("--security-opt");
        expect(secIdx).not.toBe(-1);
        expect(args[secIdx + 1]).toBe("seccomp=unconfined");
    });

    it("sets working directory with -w", () => {
        const mountPath = "/project/test-abc123";
        const args = buildDockerRunArgs(
            makeOpts({ projectMountPath: mountPath }),
        );
        const wIdx = args.indexOf("-w");
        expect(wIdx).not.toBe(-1);
        expect(args[wIdx + 1]).toBe(mountPath);
    });

    it("sets --pids-limit", () => {
        const args = buildDockerRunArgs(makeOpts({ pidsLimit: "4096" }));
        const pidIdx = args.indexOf("--pids-limit");
        expect(pidIdx).not.toBe(-1);
        expect(args[pidIdx + 1]).toBe("4096");
    });
});

// ===========================================================================
// 3. Volume mounts — completeness
// ===========================================================================
describe("buildDockerRunArgs — volume mounts", () => {
    it("has these places. Before you change this list: can a container without the change go on? If not, raise CONTAINER_SHAPE and LOWEST_SHAPE", () => {
        const args = buildDockerRunArgs(makeOpts());
        const places = args.flatMap((flag, index) => flag === "-v" ? [args[index + 1].replace(/:ro$/, "").split(":").at(-1)!]
            : flag === "--tmpfs" ? [args[index + 1].split(":")[0]]
            : flag === "--mount" ? [/(?:dst|target)=([^,]+)/.exec(args[index + 1])![1]] : []);
        expect(places.sort()).toMatchInlineSnapshot(`
          [
            "/home/ccc/.claude",
            "/home/ccc/.claude.json",
            "/home/ccc/.claude/ide",
            "/home/ccc/.codex/packages",
            "/home/ccc/.local/share/mise",
            "/project/myproject-abc123",
          ]
        `);
        expect(extractLabels(args)["ccc.shape"]).toBe(String(CONTAINER_SHAPE));
    });

    it("persists the project mount identity contract as a runtime label", () => {
        const labels = extractLabels(buildDockerRunArgs(makeOpts()));
        expect(labels["ccc.project.mount-identity"]).toBe("project-identity-digest");
    });

    it("persists the device-lab mount identity contract as a runtime label", () => {
        const args = buildDockerRunArgs(makeOpts({ deviceLabMountIdentity: "identity-digest" }));
        const labels = extractLabels(args);
        expect(labels["ccc.device-lab.mount-identity"]).toBe("identity-digest");
    });

    it("mounts project directory", () => {
        const args = buildDockerRunArgs(makeOpts());
        const mounts = extractVolumeMounts(args);
        expect(mounts).toContain(
            "/home/user/myproject:/project/myproject-abc123",
        );
    });

    it("mounts claude directory", () => {
        const args = buildDockerRunArgs(makeOpts());
        const mounts = extractVolumeMounts(args);
        expect(mounts).toContain(
            "/home/user/.ccc/claude:/home/ccc/.claude",
        );
    });

    it("mounts claude.json file", () => {
        const args = buildDockerRunArgs(makeOpts());
        const mounts = extractVolumeMounts(args);
        expect(mounts).toContain(
            "/home/user/.ccc/claude.json:/home/ccc/.claude.json",
        );
    });

    it("mounts IDE lock files directory", () => {
        const args = buildDockerRunArgs(makeOpts());
        const mounts = extractVolumeMounts(args);
        expect(mounts).toContain(
            "/home/user/.claude/ide:/home/ccc/.claude/ide",
        );
    });

    it("mounts mise cache as named volume", () => {
        const args = buildDockerRunArgs(makeOpts());
        const mounts = extractVolumeMounts(args);
        expect(mounts).toContain(
            "ccc-mise-cache:/home/ccc/.local/share/mise",
        );
    });

    it("runs the runtime init as PID 1, before the image name", () => {
        const args = buildDockerRunArgs(makeOpts());
        expect(args).toContain("--init");
        expect(args.indexOf("--init")).toBeLessThan(args.lastIndexOf("ccc"));
        expect(args.at(-1)).toBe("ccc");
    });

    it("mounts codex daemon packages as a named volume nested in the codex credential dir", () => {
        const args = buildDockerRunArgs(makeOpts());
        const mounts = extractVolumeMounts(args);
        expect(mounts).toContain(
            "ccc-codex-packages:/home/ccc/.codex/packages",
        );
    });

    it("mounts device-lab state when provided", () => {
        const args = buildDockerRunArgs(makeOpts({
            deviceLabStateHostDir: "/home/user/.ccc/devices",
            deviceLabOwnerId: "0123456789abcdef",
            deviceLabOwnerAuthFile: "/home/user/.ccc/devices/broker/auth/0123456789abcdef.json",
            containerDevicesHostDir: "/home/user/.ccc/container-devices/0123456789abcdef",
        }));
        const mounts = extractVolumeMounts(args);
        expect(mounts).toContain(
            "/home/user/.ccc/devices:/home/ccc/.ccc/devices:ro",
        );
        expect(mounts).toContain(`${join("/home/user/.ccc/devices", "owners", "0123456789abcdef")}:/home/ccc/.ccc/devices/owners/0123456789abcdef:ro`);
        expect(mounts).toContain("/home/user/.ccc/container-devices/0123456789abcdef:/home/ccc/.ccc/own-devices");
        expect(mounts).toContain("/home/user/.ccc/devices/broker/auth/0123456789abcdef.json:/run/ccc-device-broker-auth/owner.json:ro");
        expect(args).toContain("/home/ccc/.ccc/devices/owners:rw,noexec,nosuid,nodev,mode=0711");
        expect(args).toContain("/home/ccc/.ccc/devices/broker/auth:rw,noexec,nosuid,nodev,mode=0711");
        expect(args.join(" ")).not.toMatch(/\/home\/ccc\/\.ccc\/devices\/(?:owners|broker\/auth):[^ ]*\b(?:uid|gid)=1000\b/);
        expect(extractEnvVars(args).CCC_DEVICE_BROKER_AUTH_FILE).toBe("/run/ccc-device-broker-auth/owner.json");
    });

    it("mounts docker socket on explicit opt-in", () => {
        const args = buildDockerRunArgs({ ...makeOpts(), managerSocket: true });
        const mounts = extractVolumeMounts(args);
        expect(mounts).toContain(
            "/var/run/docker.sock:/var/run/docker.sock",
        );
    });

    it("has exactly 7 volume mounts without SSH when device-lab state is mounted", () => {
        const args = buildDockerRunArgs(makeOpts({ hostSshDir: null, sshAgentSocket: null, deviceLabStateHostDir: "/home/user/.ccc/devices" }));
        const mounts = extractVolumeMounts(args);
        expect(mounts).toHaveLength(7);
    });

    it("has exactly 8 volume mounts with SSH keys only when device-lab state is mounted", () => {
        const args = buildDockerRunArgs(
            makeOpts({ hostSshDir: "/home/user/.ssh", sshAgentSocket: null, deviceLabStateHostDir: "/home/user/.ccc/devices" }),
        );
        const mounts = extractVolumeMounts(args);
        expect(mounts).toHaveLength(8);
    });

    it("has exactly 8 volume mounts with agent socket only when device-lab state is mounted", () => {
        const args = buildDockerRunArgs(
            makeOpts({ hostSshDir: null, sshAgentSocket: "/tmp/agent.sock", deviceLabStateHostDir: "/home/user/.ccc/devices" }),
        );
        const mounts = extractVolumeMounts(args);
        expect(mounts).toHaveLength(8);
    });

    it("has exactly 9 volume mounts with both SSH keys and agent socket when device-lab state is mounted", () => {
        const args = buildDockerRunArgs(
            makeOpts({ hostSshDir: "/home/user/.ssh", sshAgentSocket: "/tmp/agent.sock", deviceLabStateHostDir: "/home/user/.ccc/devices" }),
        );
        const mounts = extractVolumeMounts(args);
        expect(mounts).toHaveLength(9);
    });
});

// ===========================================================================
// 4. Idempotency & determinism
// ===========================================================================
describe("buildDockerRunArgs — determinism", () => {
    it("produces identical output for identical input", () => {
        const opts = makeOpts({ hostSshDir: "/home/user/.ssh" });
        const a = buildDockerRunArgs(opts);
        const b = buildDockerRunArgs(opts);
        expect(a).toEqual(b);
    });

    it("does not mutate the options object", () => {
        const opts = makeOpts({ hostSshDir: "/home/user/.ssh" });
        const frozen = JSON.parse(JSON.stringify(opts));
        buildDockerRunArgs(opts);
        expect(opts).toEqual(frozen);
    });
});

// ===========================================================================
// 5. Edge cases
// ===========================================================================
describe("buildDockerRunArgs — edge cases", () => {
    it("handles empty string hostSshDir as truthy (still mounts)", () => {
        // Empty string is falsy in JS, so it should NOT mount
        const args = buildDockerRunArgs(makeOpts({ hostSshDir: "" as any }));
        const mounts = extractVolumeMounts(args);
        const sshMount = mounts.find((m) => m.includes(".ssh"));
        expect(sshMount).toBeUndefined();
    });

    it("handles paths with trailing slash", () => {
        const args = buildDockerRunArgs(
            makeOpts({ hostSshDir: "/home/user/.ssh/" }),
        );
        const mounts = extractVolumeMounts(args);
        const sshMount = mounts.find((m) => m.includes(".ssh"));
        expect(sshMount).toBe("/home/user/.ssh/:/home/ccc/.ssh:ro");
    });

    it("uses custom image name", () => {
        const args = buildDockerRunArgs(
            makeOpts({ imageName: "ccc:custom" }),
        );
        expect(args[args.length - 1]).toBe("ccc:custom");
    });

    it("respects different pids-limit values", () => {
        const unlimited = buildDockerRunArgs(makeOpts({ pidsLimit: "-1" }));
        const limited = buildDockerRunArgs(makeOpts({ pidsLimit: "100" }));

        const getLimit = (args: string[]) =>
            args[args.indexOf("--pids-limit") + 1];

        expect(getLimit(unlimited)).toBe("-1");
        expect(getLimit(limited)).toBe("100");
    });

    it("includes extra mounts when provided", () => {
        const args = buildDockerRunArgs(
            makeOpts({
                extraMounts: [
                    { hostPath: "/host/.git", containerPath: "/host/.git" },
                    { hostPath: "/host/.git", containerPath: "/project/source/.git" },
                ],
            }),
        );
        const mounts = extractVolumeMounts(args);

        expect(mounts).toContain("/host/.git:/host/.git");
        expect(mounts).toContain("/host/.git:/project/source/.git");
    });

    it("does not include extra mounts when not provided", () => {
        const withMounts = buildDockerRunArgs(
            makeOpts({
                extraMounts: [
                    { hostPath: "/host/.git", containerPath: "/host/.git" },
                ],
            }),
        );
        const withoutMounts = buildDockerRunArgs(makeOpts());

        expect(extractVolumeMounts(withMounts).length).toBe(
            extractVolumeMounts(withoutMounts).length + 1,
        );
    });
});

// ===========================================================================
// 6. Clipboard port file mount
// ===========================================================================
describe("buildDockerRunArgs — clipboard port file", () => {
    let tmpDir: string;
    let portFile: string;

    function setup(): void {
        tmpDir = join(tmpdir(), `ccc-test-${Date.now()}`);
        mkdirSync(tmpDir, { recursive: true });
        portFile = join(tmpDir, "clipboard.port");
        writeFileSync(portFile, "12345:supersecrettoken");
    }

    function teardown(): void {
        try { rmSync(tmpDir, { recursive: true }); } catch { /* ignore */ }
    }

    it("never binds a clipboard port file or shared directory even with legacy options", () => {
        setup();
        try {
            const legacy = { ...makeOpts(), clipboardPortFile: portFile, clipboardFilesHostDir: tmpDir };
            expect(buildDockerRunArgs(legacy)).toEqual(buildDockerRunArgs(makeOpts()));
        } finally { teardown(); }
    });
});

// ===========================================================================
// 7. Container labels (Docker Compose grouping)
// ===========================================================================
describe("buildDockerRunArgs — container labels", () => {
    it("includes Docker Compose grouping labels", () => {
        const args = buildDockerRunArgs(makeOpts());
        const labels = extractLabels(args);
        expect(labels["com.docker.compose.project"]).toBe("ccc");
        expect(labels["com.docker.compose.service"]).toBe("ccc-myproject-abc123");
        expect(labels["com.docker.compose.oneoff"]).toBe("False");
        expect(labels["com.docker.compose.version"]).toBe("2");
        expect(labels["com.docker.compose.container-number"]).toBe("1");
    });

    it("includes ccc metadata labels", () => {
        const args = buildDockerRunArgs(makeOpts());
        const labels = extractLabels(args);
        expect(labels["ccc.managed"]).toBe("true");
        expect(labels["ccc.project.path"]).toBe("/home/user/myproject");
        expect(labels["ccc.profile"]).toBe("");
        expect(labels["ccc.cli.version"]).toBeDefined();
    });

    it("records the explicit profile namespace", () => {
        const labels = extractLabels(buildDockerRunArgs(makeOpts({ profile: "work" })));
        expect(labels["ccc.profile"]).toBe("work");
    });

    it("sets com.docker.compose.service to the container name", () => {
        const args = buildDockerRunArgs(makeOpts({ containerName: "ccc-other-xyz999" }));
        const labels = extractLabels(args);
        expect(labels["com.docker.compose.service"]).toBe("ccc-other-xyz999");
    });

    it("sets ccc.project.path to fullPath", () => {
        const args = buildDockerRunArgs(makeOpts({ fullPath: "/custom/path/project" }));
        const labels = extractLabels(args);
        expect(labels["ccc.project.path"]).toBe("/custom/path/project");
    });

    it("image name is still the last argument after labels", () => {
        const args = buildDockerRunArgs(makeOpts({ imageName: "ccc" }));
        expect(args[args.length - 1]).toBe("ccc");
    });
});

// ===========================================================================
// CCC_PROXY_ENABLED — entrypoint gate for the in-container iptables/proxy
// setup. Set for runtimes where --network host doesn't actually expose the
// host loopback to the container.
// ===========================================================================
describe("buildDockerRunArgs — CCC_PROXY_ENABLED", () => {
    it("omits CCC_PROXY_ENABLED when proxyEnabled is unset", () => {
        const args = buildDockerRunArgs(makeOpts());
        const envs = extractEnvVars(args);
        expect(envs).not.toHaveProperty("CCC_PROXY_ENABLED");
    });

    it("omits CCC_PROXY_ENABLED when proxyEnabled is false", () => {
        const args = buildDockerRunArgs(makeOpts({ proxyEnabled: false }));
        const envs = extractEnvVars(args);
        expect(envs).not.toHaveProperty("CCC_PROXY_ENABLED");
    });

    it("marks VM-backed containers with CCC_CONTAINER_HOST_REMOTE=1 independently of the proxy opt-out", () => {
        const marked = buildDockerRunArgs(makeOpts({ proxyEnabled: false, containerHostRemote: true }));
        expect(marked).toContain("CCC_CONTAINER_HOST_REMOTE=1");
        expect(marked).not.toContain("CCC_PROXY_ENABLED=1");
        expect(buildDockerRunArgs(makeOpts({ containerHostRemote: false }))).not.toContain("CCC_CONTAINER_HOST_REMOTE=1");
    });

    it("sets CCC_PROXY_ENABLED=1 when proxyEnabled is true", () => {
        const args = buildDockerRunArgs(makeOpts({ proxyEnabled: true }));
        const envs = extractEnvVars(args);
        expect(envs["CCC_PROXY_ENABLED"]).toBe("1");
    });
});

describe("buildDockerRunArgs — device-lab owner basis", () => {
    it("does not pass device-lab owner basis through container env", () => {
        const args = buildDockerRunArgs(makeOpts());
        const envs = extractEnvVars(args);
        expect(envs).not.toHaveProperty("CCC_DEVICE_LAB_OWNER_BASIS");
    });
});

describe("buildDockerRunArgs — lab-runner profile", () => {
    it("does not add lab-runner mounts, env, or devices by default", () => {
        const args = buildDockerRunArgs(makeOpts());
        const mounts = extractVolumeMounts(args);
        const envs = extractEnvVars(args);

        expect(mounts.some((mount) => mount.includes("lab-state"))).toBe(false);
        expect(envs).not.toHaveProperty("CCC_LAB_RUNNER");
        expect(args).not.toContain("--device");
        expect(args).not.toContain("--privileged");
    });

    it("reports unsupported without a lab state volume or /dev/kvm", () => {
        const args = buildDockerRunArgs(makeOpts({
            labRunner: {
                status: "unsupported",
                stateVolumeName: "ccc-project-lab-state",
                stateContainerDir: "/home/ccc/.ccc/labs",
                networkMode: "user",
                unsupportedReason: "/dev/kvm is not available",
            },
        }));
        const mounts = extractVolumeMounts(args);
        const envs = extractEnvVars(args);

        expect(mounts.some((mount) => mount.endsWith(":/home/ccc/.ccc/labs"))).toBe(false);
        expect(envs["CCC_LAB_RUNNER"]).toBe("1");
        expect(envs["CCC_LAB_RUNNER_STATUS"]).toBe("unsupported");
        expect(envs["CCC_LAB_STATE_DIR"]).toBe("/home/ccc/.ccc/labs");
        expect(envs["CCC_LAB_NET_MODE"]).toBe("user");
        expect(envs["CCC_LAB_RUNNER_UNSUPPORTED_REASON"]).toBe("/dev/kvm is not available");
        expect(args).not.toContain("--device");
        expect(args).not.toContain("/dev/kvm:/dev/kvm");
        expect(args).not.toContain("/dev/net/tun:/dev/net/tun");
        expect(args).not.toContain("--privileged");
    });

    it("adds bounded KVM device wiring when lab-runner is ready", () => {
        const args = buildDockerRunArgs(makeOpts({
            labRunner: {
                status: "ready",
                stateVolumeName: "ccc-project-lab-state",
                stateContainerDir: "/home/ccc/.ccc/labs",
                kvmDevicePath: "/dev/kvm",
                kvmGroupId: 108,
                networkMode: "user",
            },
        }));
        const mounts = extractVolumeMounts(args);
        const envs = extractEnvVars(args);

        expect(mounts).toContain("ccc-project-lab-state:/home/ccc/.ccc/labs");
        expect(envs["CCC_LAB_RUNNER_STATUS"]).toBe("ready");
        expect(envs["CCC_LAB_NET_MODE"]).toBe("user");
        expect(envs).not.toHaveProperty("CCC_LAB_TUN_PATH");
        expect(args).toContain("--device");
        expect(args).toContain("/dev/kvm:/dev/kvm");
        expect(args).not.toContain("/dev/net/tun:/dev/net/tun");
        expect(args).toContain("--group-add");
        expect(args).toContain("108");
        expect(args).not.toContain("--privileged");
    });
});


describe("identity-scoped persistent tool volumes", () => {
    it.each([1000, 1001])("keeps both caches and labels bound to UID/GID %s", uid => {
        const identity = { uid, gid: uid, mapping: "host" as const, contractVersion: "1" };
        const args = buildDockerRunArgs(makeOpts({ identity,
            miseVolumeName: getIdentityMiseVolumeName(identity),
            codexPackagesVolumeName: getIdentityCodexPackagesVolumeName(identity),
            imageName: `sha256:${"1".repeat(64)}`,
        }));
        const mounts = extractVolumeMounts(args);
        expect(mounts).toContain(`ccc-mise-cache-v1-host-${uid}-${uid}:/home/ccc/.local/share/mise`);
        expect(mounts).toContain(`ccc-codex-packages-v1-host-${uid}-${uid}:/home/ccc/.codex/packages`);
        expect(mounts).not.toContain("ccc-mise-cache:/home/ccc/.local/share/mise");
        expect(mounts).not.toContain("ccc-codex-packages:/home/ccc/.codex/packages");
        expect(extractLabels(args)).toMatchObject(getIdentityLabels(identity));
        expect(args).toContain(`sha256:${"1".repeat(64)}`);
    });

    it("points dockerNote at the exact nested Docker access settings path (Batch 10A)", () => {
        expect(dockerNote).toContain("계정 및 설정 > 고급 > 실행 환경 > 컨테이너에서 Docker 사용");
        expect(dockerNote).not.toContain("계정 및 설정 > 실행 환경 > Docker 사용");
    });
});
