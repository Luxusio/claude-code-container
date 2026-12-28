import { describe, expect, it } from "vitest";

import { hyperVGuestDnsServers, hyperVGuestHostname, sshBaseArgs } from "@ccc/device-lab/host-control/hyper-v/core.js";
import { windowsFocusWindowCommand, windowsWindowListCommand } from "@ccc/device-lab/device-lab/broker/hyper-v/window-list.js";

describe("Hyper-V guest network settings", () => {
    it("puts the name servers of the host before the public ones", () => {
        expect(hyperVGuestDnsServers(["10.1.0.53", "fe80::1", "10.1.0.54", "10.1.0.55"]))
            .toEqual(["10.1.0.53", "10.1.0.54", "1.1.1.1", "8.8.8.8"]);
        expect(hyperVGuestDnsServers(["127.0.0.1", "169.254.1.1", "8.8.8.8"])).toEqual(["8.8.8.8", "1.1.1.1"]);
        expect(hyperVGuestDnsServers([])).toEqual(["1.1.1.1", "8.8.8.8"]);
    });

    it("gives a guest a host name that Linux accepts", () => {
        const name = hyperVGuestHostname(`Ubuntu_Build-${"x".repeat(100)}`, "0123456789abcdef".repeat(2));
        expect(name).toMatch(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])$/);
        expect(name).toContain("ccc-ubuntu-build-x");
        expect(hyperVGuestHostname("한글", "0".repeat(32))).toBe("ccc-vm-000000000000");
    });

    it("keeps a known hosts path with spaces in one piece", () => {
        const args = sshBaseArgs({
            executable: "ssh", deviceRoot: "/Users/Hong Gildong/device", privateRoot: "/Users/Hong Gildong/private",
            sshPrivateKeyPath: "/Users/Hong Gildong/private/id", knownHostsPath: "/Users/Hong Gildong/private/known_hosts",
            guestUsername: "ccc01234567", networkAddress: "172.29.0.10",
        });
        expect(args.find((arg) => arg.startsWith("UserKnownHostsFile="))).toMatch(/^UserKnownHostsFile="[^"]*Hong Gildong[^"]*known_hosts"$/);
    });
});

describe("Windows guest windows", () => {
    it("neither shows nor lists the window of its own query", () => {
        expect(windowsWindowListCommand()).toContain("-WindowStyle Hidden");
        expect(windowsWindowListCommand()).toContain("if($id -ne $PID)");
    });

    it("restores only a minimized window, so a maximized one keeps its size", () => {
        expect(windowsFocusWindowCommand("42")).toContain("if([CCCFocus]::IsIconic($h)){[void][CCCFocus]::ShowWindowAsync($h,9)}");
    });
});
