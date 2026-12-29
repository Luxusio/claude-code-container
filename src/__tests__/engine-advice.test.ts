import { describe, expect, it } from "vitest";
import { engineAdvice, lostContextAdvice, type EngineConnection } from "../runtime/domain/engine-advice.js";

const docker: EngineConnection = { runtime: "docker", address: "unix:///var/run/docker.sock", machine: false, platform: "linux", wsl: false, chosenBy: undefined };
const refused = "permission denied while trying to connect to the docker API at unix:///var/run/docker.sock";

describe("advice for an engine that does not answer", () => {
    it.each<[string, string, Partial<EngineConnection>, RegExp]>([
        ["a user without the right on Linux", refused, {}, /may not use Docker.*usermod -aG docker/],
        ["a user without the right, in the short words of Docker", "dial unix /var/run/docker.sock: connect: permission denied", {}, /may not use Docker/],
        ["a user without the right on Windows", "error during connect: open //./pipe/docker_engine: Access is denied.", { platform: "win32", address: "npipe:////./pipe/docker_engine" }, /docker-users/],
        ["another computer from a variable", "", { address: "tcp://build.test:2376", chosenBy: "DOCKER_HOST" }, /computer build\.test:2376 \(DOCKER_HOST\).*Remove DOCKER_HOST/],
        ["another computer from a context", "", { address: "ssh://build.test" }, /computer build\.test,.*docker context use default/],
        ["Colima", "", { platform: "darwin", address: "unix:///Users/a/.colima/default/docker.sock" }, /colima start/],
        ["an older Colima", "", { platform: "darwin", address: "unix:///Users/a/.colima/docker.sock" }, /with: colima start\./],
        ["another profile of Colima", "", { platform: "darwin", address: "unix:///Users/a/.config/colima/work/docker.sock" }, /colima start work/],
        ["another computer that refuses the user", refused, { address: "ssh://build.test" }, /build\.test, which refuses your user.*allow your user there/],
        ["another computer that refuses the sign-in", "stderr=me@build.test: Permission denied (publickey,password).", { address: "ssh://me@build.test" }, /build\.test, which does not accept your SSH sign-in.*ssh-add/],
        ["another computer that refuses the sign-in to Podman", "ssh: handshake failed: ssh: unable to authenticate, attempted methods [none publickey], no supported methods remain", { runtime: "podman", address: "ssh://me@build.test/run/podman.sock" }, /does not accept your SSH sign-in/],
        ["another computer with an unknown key", "Host key verification failed.", { address: "ssh://build.test" }, /build\.test, which has an SSH key that this computer does not know/],
        ["another computer that is off", "ssh: connect to host build.test port 22: Connection refused", { address: "ssh://build.test" }, /build\.test, which does not answer/],
        ["a user without the right on a Mac", refused, { platform: "darwin" }, /start it as your own user/],
        ["Docker of the user", "", { address: "unix:///run/user/1000/docker.sock" }, /systemctl --user start docker/],
        ["WSL", "", { wsl: true }, /Docker Desktop on Windows/],
        ["the machine of Podman", "", { runtime: "podman", machine: true, address: "ssh://core@127.0.0.1:5000/run/podman.sock" }, /podman machine start/],
    ])("names cause and remedy: %s", (_name, said, engine, expected) => {
        expect(engineAdvice(said, { ...docker, ...engine })).toMatch(expected);
    });

    it("shows no sign-in name or password of an address", () => {
        expect(engineAdvice("", { ...docker, address: "tcp://someone:secret@build.test:2376" })).not.toMatch(/someone|secret/);
    });

    it("leaves everything else to the usual advice", () => {
        expect(engineAdvice("Cannot connect to the Docker daemon", docker)).toBeUndefined();
        expect(engineAdvice("", { ...docker, address: "tcp://" })).toBeUndefined();
        for (const host of ["localhost", "127.0.0.1", "0.0.0.0", "[::1]", "host.docker.internal"]) expect(engineAdvice("", { ...docker, address: `tcp://${host}:2375` })).toBeUndefined();
        expect(engineAdvice("", { ...docker, runtime: "podman", address: null })).toBeUndefined();
    });
});

it("names a context that is gone, and where it was chosen", () => {
    const said = 'context "colima": context not found: open /home/a/.docker/contexts/meta/x/meta.json: no such file or directory';
    expect(lostContextAdvice(said, true)).toMatch(/"colima".*Remove DOCKER_CONTEXT/);
    expect(lostContextAdvice(said, false)).toMatch(/"colima".*docker context use default/);
    expect(lostContextAdvice("something else", false)).toBeUndefined();
});
