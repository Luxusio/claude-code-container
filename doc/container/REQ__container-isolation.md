---
area: container
slug: container-isolation
status: current
---

# REQ — Each container has its own ports and its own screen

## Requirement

A new container on a Docker runtime that keeps containers in a VM (Docker
Desktop) joins the bridge network `ccc-isolated` instead of the host network.

- Two containers can listen on the same port. Neither reaches the other: the
  bridge is created with `com.docker.network.bridge.enable_icc=false`.
- The virtual display `:99` belongs to one container. `ccc-x11-bridge` starts
  Xvfb with `-nolisten local`, because the abstract X socket belongs to the
  network and would be shared on the host network.
- `localhost` keeps its meaning. ccc-proxy tries the container first and then
  the computer through `host.docker.internal`.
- CCC creates the network when it is missing. It refuses a network of that name
  that lets containers reach each other, and does not change it.
- One network serves every container, so Docker's address pools set no limit on
  the number of projects.

## Existing containers

The run contract compares the network in one case only: a container on
`ccc-isolated`, while the engine has no VM (such as Docker Engine installed in a
WSL distribution, which earlier versions took for a VM). Its sessions cannot
reach the computer. While it runs, sessions join it and are told so. Once it is
stopped, CCC asks before it replaces it.

In a VM the network is not compared. An existing container keeps the
host network and is not stopped or created again for this change. It moves to
the isolated network when it is replaced for another reason, such as a new image
or `ccc rm`. Until then, old containers still share a network with each other.
They also share one ccc-proxy. When the container that runs it ends, another one
takes over within a few seconds.

## Where the host network stays

- **Native Linux.** The clipboard, the agent server and the device broker answer
  on the host's loopback, which only the host network reaches. Moving needs
  another route to them. A browser on that computer also opens the apps of a
  container directly today. Its containers have separate displays, not ports.
- **`CCC_DISABLE_PROXY=1`.** Without ccc-proxy only the host network can reach
  the computer on `localhost`. It is also the way back for someone who turned on
  host networking in Docker Desktop to open container ports in a browser.
- **Podman**, and containers that `ccc remote` starts on another computer.

## What changes for a user

A project that used a server started inside another project's container no longer
reaches it. Servers on the computer, and containers that publish a port, are
still reached on `localhost`.

The container also gets `CCC_LIVE_WEB=1`. It allows the browser of the agent to
open a DevTools port, which only programs of the container can reach. See
[live screens](../device-lab/GUIDE__live-screen.md).

## Verification

`isolated-network.test.ts` covers the network, `docker.test.ts` the choice for
each runtime. On Docker Desktop 4.103 two containers of `ccc:latest` were created
with the built arguments: each served port 3000 and had its own `:99`, both
reached a server on the Mac's loopback and the internet, and one could not reach
the other. Windows and Docker Desktop with host networking turned on were not
tried.
