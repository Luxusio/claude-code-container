import { describe, expect, it } from "vitest";
import { createContainerLaunchArguments } from "../../container/application/container-launch-arguments.js";
import type { ContainerLaunchOptions } from "../../container/domain/container-launch-arguments.js";
import type { ContainerLaunchArgumentPorts } from "../../container/ports/container-launch-arguments.js";

function fixture() {
    const facts = { ownerDirectory: "/native/owner" };
    const ports: ContainerLaunchArgumentPorts<object> = {
        observeHostFacts: () => facts, identityLabels: () => [["duplicate", "first"], ["duplicate", "second"]],
        readCliVersion: () => "version", readFoldersLabel: () => "folders", readProjectMountIdentityLabel: () => "project.identity",
        readDeviceLabMountIdentityLabel: () => "device.identity", readCodexPackagesVolumeName: () => "packages",
        readCodexPackagesContainerDir: () => "/packages", readBrokerAuthContainerFile: () => "/auth",
    };
    const options: ContainerLaunchOptions<object> = {
        containerName: "x".repeat(80), fullPath: "/project", projectMountPath: "/guest",
        credentialMounts: [{ hostPath: "/same", containerPath: "/credential" }, { hostPath: "/same", containerPath: "/credential" }],
        gitIdentityMounts: [{ hostPath: "/git", containerPath: "/git" }],
        claudeJsonFile: "/claude.json", miseVolumeName: "mise", pidsLimit: "300", imageName: "sha256:pinned",
        hostSshDir: "/ssh", sshAgentSocket: "/agent",
    };
    return { facts, options, app: createContainerLaunchArguments(ports) };
}
describe("semantic launch plan", () => {
    it("retains launch authority and ordered duplicate mounts", () => {
        const f = fixture(); const plan = f.app.buildPlan(f.options);
        expect(plan).toMatchObject({ containerName: f.options.containerName, hostname: "x".repeat(63), imageName: "sha256:pinned", network: "host", init: true, seccomp: "unconfined" });
        // So that a CCC inside finds its own container on any network.
        expect(plan.operations[0]).toEqual({ kind: "env", key: "CCC_CONTAINER_NAME", value: f.options.containerName });
        expect(plan.operations.slice(1, 6)).toEqual([
            { kind: "bind", source: "/project", destination: "/guest" },
            { kind: "bind", source: "/same", destination: "/credential" },
            { kind: "bind", source: "/same", destination: "/credential" },
            { kind: "bind", source: "/git", destination: "/git", readonly: true },
            { kind: "bind", source: "/claude.json", destination: "/home/ccc/.claude.json" },
        ]);
        expect(plan.operations).toContainEqual({ kind: "execution", workdir: "/guest", pidsLimit: "300" });
        expect(plan.operations).not.toContainEqual({ kind: "socket" });
        expect(plan.operations).toContainEqual({ kind: "ssh-command" });
    });
    it.each([true, false])("remembers the path of the SSH agent only for an engine that hides it: %s", sshAgentLabel => {
        const f = fixture(); f.options.sshAgentLabel = sshAgentLabel;
        const labels = f.app.buildPlan(f.options).operations.filter(op => op.kind === "label" && op.key === "ccc.ssh-agent");
        expect(labels).toEqual(sshAgentLabel ? [{ kind: "label", key: "ccc.ssh-agent", value: "/agent" }] : []);
    });
    it("makes a container without the project and says so", () => {
        const f = fixture(); f.options.foldersLater = true; f.options.extraMounts = [{ hostPath: "/host/worktrees", containerPath: "/repo/worktrees", readonly: true }];
        const ops = f.app.buildPlan(f.options).operations;
        expect(ops.filter(op => op.kind === "bind" && ["/guest", "/repo/worktrees"].includes(op.destination))).toEqual([]);
        expect(ops).toContainEqual(expect.objectContaining({ kind: "tmpfs", destination: "/project" }));
        expect(ops).toContainEqual({ kind: "execution", workdir: "/project", pidsLimit: "300" });
        expect(JSON.stringify(ops)).toContain("folders");
    });
    it.each([
        ["this computer's own network", {}, [], ["NET_RAW"]],
        ["a network of its own", { isolatedNetwork: "ccc-isolated" }, ["NET_ADMIN"], []],
        ["the proxy to this computer", { proxyEnabled: true }, ["NET_ADMIN"], []],
    ])("gives network rights only where the entrypoint needs them: %s", (_name, change, capabilities, droppedCapabilities) => {
        const f = fixture(); Object.assign(f.options, change);
        expect(f.app.buildPlan(f.options)).toMatchObject({ capabilities, droppedCapabilities });
    });
    it("joins the isolated network when one is given", () => {
        const f = fixture(); f.options.isolatedNetwork = "ccc-isolated";
        expect(f.app.buildPlan(f.options).network).toBe("ccc-isolated");
    });
    it("propagates worktree protection and writable index overlays", () => {
        const f = fixture();
        f.options.extraMounts = [
            { hostPath: "/host/worktrees", containerPath: "/repo/worktrees", readonly: true },
            { hostPath: "/host/worktrees/a", containerPath: "/repo/worktrees/a", readonly: false },
        ];
        const ops = f.app.buildPlan(f.options).operations;
        expect(ops.filter(op => op.kind === "bind" && op.destination.startsWith("/repo/"))).toEqual([
            { kind: "bind", source: "/host/worktrees", destination: "/repo/worktrees", readonly: true },
            { kind: "bind", source: "/host/worktrees/a", destination: "/repo/worktrees/a" },
        ]);
    });
    it("preserves owner overlays and readonly auth before persistent volumes", () => {
        const f = fixture(); Object.assign(f.options, { deviceLabStateHostDir: "/state", deviceLabOwnerId: "owner", deviceLabOwnerAuthFile: "/native/auth", containerDevicesHostDir: "/own" });
        const ops = f.app.buildPlan(f.options).operations;
        const start = ops.findIndex(op => op.kind === "bind" && op.source === "/state");
        expect(ops.slice(start, start + 7)).toEqual([
            { kind: "bind", source: "/state", destination: "/home/ccc/.ccc/devices", readonly: true },
            { kind: "tmpfs", destination: "/home/ccc/.ccc/devices/owners", mode: 0o711, noexec: true, nosuid: true, nodev: true },
            { kind: "bind", source: "/native/owner", destination: "/home/ccc/.ccc/devices/owners/owner", readonly: true },
            { kind: "bind", source: "/own", destination: "/home/ccc/.ccc/own-devices" },
            { kind: "tmpfs", destination: "/home/ccc/.ccc/devices/broker/auth", mode: 0o711, noexec: true, nosuid: true, nodev: true },
            { kind: "bind", source: "/native/auth", destination: "/auth", readonly: true },
            { kind: "env", key: "CCC_DEVICE_BROKER_AUTH_FILE", value: "/auth" },
        ]);
    });
    it("ignores obsolete clipboard mount options and preserves duplicate labels after extra mounts", () => {
        const f = fixture(); Object.assign(f.options, { identity: {}, projectMountIdentity: "physical", deviceLabMountIdentity: "devices", extraMounts: [{ hostPath: "/extra", containerPath: "/extra" }], clipboardPortFile: "/port", clipboardFilesHostDir: "/files", proxyEnabled: true, containerHostRemote: true });
        const ops = f.app.buildPlan(f.options).operations;
        expect(ops.slice(-6)).toEqual([
            { kind: "bind", source: "/extra", destination: "/extra" },
            { kind: "management-labels", projectPath: "/project", profile: "", cliVersion: "version" },
            { kind: "label", key: "project.identity", value: "physical" },
            { kind: "label", key: "duplicate", value: "first" }, { kind: "label", key: "duplicate", value: "second" },
            { kind: "label", key: "device.identity", value: "devices" },
        ]);
        expect(ops).toContainEqual({ kind: "env", key: "CCC_PROXY_ENABLED", value: "1" });
        expect(ops).toContainEqual({ kind: "env", key: "CCC_CONTAINER_HOST_REMOTE", value: "1" });
        expect(ops.some(op => op.kind === "bind" && ["/files", "/port"].includes(op.source))).toBe(false);
        expect(f.app.buildPlan(f.options).operations).not.toContainEqual({ kind: "bind", source: "/port", destination: "/run/ccc/clipboard.port", readonly: true });
    });
    it("retains group zero and omits unsupported lab state and devices", () => {
        const f = fixture(); f.options.labRunner = { status: "ready", stateVolumeName: "labs", stateContainerDir: "/labs", kvmDevicePath: "/dev/kvm", kvmGroupId: 0, networkMode: "user" };
        const ready = f.app.buildPlan(f.options).operations;
        expect(ready).toContainEqual({ kind: "group", id: 0 });
        expect(ready).toContainEqual({ kind: "device", source: "/dev/kvm", destination: "/dev/kvm" });
        f.options.labRunner = { ...f.options.labRunner, status: "unsupported", unsupportedReason: "unavailable" };
        const unsupported = f.app.buildPlan(f.options).operations;
        expect(unsupported.some(op => op.kind === "device" || op.kind === "group" || (op.kind === "bind" && op.source === "labs"))).toBe(false);
        expect(unsupported).toContainEqual({ kind: "env", key: "CCC_LAB_RUNNER_UNSUPPORTED_REASON", value: "unavailable" });
    });
});

it("omits all profile binds for Mac launch plans", () => {
    const { app, options } = fixture();
    const plan = app.buildPlan({ ...options, credentialMounts: [], claudeJsonFile: null });
    expect(plan.operations.filter(op => op.kind === "bind").map(op => op.destination))
        .not.toContain("/home/ccc/.claude.json");
});
