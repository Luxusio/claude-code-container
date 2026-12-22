import { describe, it, expect, afterEach, vi } from 'vitest'
import * as net from 'net'
import nativeNet from 'net'
import { syncBuiltinESMExports } from 'node:module'

// Helper: create a TCP server that echoes with a prefix
function echoServer(prefix: string): Promise<{ port: number; server: net.Server }> {
    return new Promise((resolve) => {
        const server = net.createServer((socket) => {
            socket.on('data', (chunk) => socket.write(`${prefix}:${chunk}`))
        })
        server.listen(0, '127.0.0.1', () => {
            resolve({ port: (server.address() as net.AddressInfo).port, server })
        })
    })
}

// Helper: send data through a TCP connection and get response
function sendAndReceive(port: number, data: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
            socket.write(data)
        })
        let buf = ''
        // The servers of these tests answer once. A moment more shows an answer that is sent twice.
        socket.on('data', (chunk) => {
            if (!buf) setTimeout(() => { socket.destroy(); resolve(buf) }, 100)
            buf += chunk.toString()
        })
        socket.on('close', () => resolve(buf))
        socket.on('error', reject)
    })
}

// Refusal cases own their error source; a fixed localhost port may be routed or
// occupied on the host. The native facade suite separately holds a bound,
// non-listening allocation while exercising real kernel refusals.
function refuseFixturePorts() {
    const createConnection = nativeNet.createConnection
    vi.spyOn(nativeNet, 'createConnection').mockImplementation(((...args: [options: net.NetConnectOpts | number | string, ...rest: unknown[]]) => {
        const options = args[0]
        if (typeof options === 'object' && 'host' in options && options.host === '127.0.0.2'
            && 'port' in options && (options.port === 1 || options.port === 2)) {
            const socket = new net.Socket()
            queueMicrotask(() => socket.emit('error', Object.assign(new Error('fixture connection refused'), { code: 'ECONNREFUSED' })))
            return socket
        }
        return Reflect.apply(createConnection, nativeNet, args)
    }) as typeof net.createConnection)
    syncBuiltinESMExports()
}

describe('localhost-proxy', () => {
    const servers: net.Server[] = []
    afterEach(() => {
        for (const s of servers) s.close()
        servers.length = 0
        vi.restoreAllMocks()
        syncBuiltinESMExports()
    })

    describe('tryConnect', () => {
        it('keeps a pending connection open until its 3000ms deadline, then releases it', async () => {
            const { tryConnect } = await import('../localhost-proxy.js')
            const socket = new net.Socket()
            const connect = vi.spyOn(nativeNet, 'createConnection').mockReturnValue(socket)
            syncBuiltinESMExports()
            vi.useFakeTimers()
            let settled = false
            try {
                const pending = tryConnect('127.0.0.1', 41)
                void pending.then(() => { settled = true }, () => { settled = true })
                const rejected = expect(pending).rejects.toThrow('Connection timeout to 127.0.0.1:41')
                await vi.advanceTimersByTimeAsync(2999)
                expect(settled).toBe(false)
                expect(socket.destroyed).toBe(false)
                await vi.advanceTimersByTimeAsync(1)
                await rejected
                expect(settled).toBe(true)
                expect(socket.destroyed).toBe(true)
            } finally {
                socket.destroy()
                vi.useRealTimers()
                connect.mockRestore()
                syncBuiltinESMExports()
            }
        })

        it('connects to a listening server and returns socket', async () => {
            const { tryConnect } = await import('../localhost-proxy.js')
            const { port, server } = await echoServer('local')
            servers.push(server)

            const socket = await tryConnect('127.0.0.1', port)
            expect(socket).toBeInstanceOf(net.Socket)
            socket.destroy()
        })

        it('preserves ECONNREFUSED from the dial and releases the socket', async () => {
            const { tryConnect } = await import('../localhost-proxy.js')
            refuseFixturePorts()
            await expect(tryConnect('127.0.0.2', 1)).rejects.toMatchObject({ code: 'ECONNREFUSED' })
            const socket = vi.mocked(nativeNet.createConnection).mock.results[0].value as net.Socket
            expect(socket.destroyed).toBe(true)
        })
    })

    describe('proxyConnection', () => {
        it('proxies to local server when available (use case 2: container server)', async () => {
            const { proxyConnection } = await import('../localhost-proxy.js')

            // "local" server simulating container server
            const { port: localPort, server: localServer } = await echoServer('container')
            servers.push(localServer)

            // Create a server that calls proxyConnection for each client
            const proxyServer = net.createServer((client) => {
                proxyConnection(client, localPort, '127.0.0.1')
            })
            servers.push(proxyServer)
            await new Promise<void>((r) => proxyServer.listen(0, '127.0.0.1', r))
            const proxyPort = (proxyServer.address() as net.AddressInfo).port

            const result = await sendAndReceive(proxyPort, 'hello')
            expect(result).toBe('container:hello')
        })

        it('falls back to host when local connection refused (use case 1: host server)', async () => {
            const { proxyConnection } = await import('../localhost-proxy.js')
            refuseFixturePorts()

            // "host" server simulating host.docker.internal
            const { port: hostPort, server: hostServer } = await echoServer('host')
            servers.push(hostServer)

            // localPort: nothing listening (simulates no container server)
            const proxyServer = net.createServer((client) => {
                // Override hostAddr to 127.0.0.1 and hostPort for testing
                proxyConnection(client, 1, '127.0.0.2', '127.0.0.1', hostPort)
            })
            servers.push(proxyServer)
            await new Promise<void>((r) => proxyServer.listen(0, '127.0.0.1', r))
            const proxyPort = (proxyServer.address() as net.AddressInfo).port

            const result = await sendAndReceive(proxyPort, 'hello')
            expect(result).toBe('host:hello')
        })

        it('destroys client when both local and host fail', async () => {
            const { proxyConnection } = await import('../localhost-proxy.js')
            refuseFixturePorts()
            const proxyServer = net.createServer((client) => {
                proxyConnection(client, 1, '127.0.0.2', '127.0.0.2', 2)
            })
            servers.push(proxyServer)
            await new Promise<void>((r) => proxyServer.listen(0, '127.0.0.1', r))
            const proxyPort = (proxyServer.address() as net.AddressInfo).port

            const closed = await new Promise<boolean>((resolve) => {
                const socket = net.createConnection({ host: '127.0.0.1', port: proxyPort })
                socket.on('close', () => resolve(true))
                socket.on('error', () => resolve(true))
                setTimeout(() => { socket.destroy(); resolve(false) }, 2000)
            })
            expect(closed).toBe(true)
        })

        it('pipes data bidirectionally', async () => {
            const { proxyConnection } = await import('../localhost-proxy.js')

            // Server that sends data back AND expects more
            const { port: localPort, server: localServer } = await echoServer('bi')
            servers.push(localServer)

            const proxyServer = net.createServer((client) => {
                proxyConnection(client, localPort, '127.0.0.1')
            })
            servers.push(proxyServer)
            await new Promise<void>((r) => proxyServer.listen(0, '127.0.0.1', r))
            const proxyPort = (proxyServer.address() as net.AddressInfo).port

            // Send multiple messages
            const result = await new Promise<string>((resolve) => {
                const socket = net.createConnection({ host: '127.0.0.1', port: proxyPort }, () => {
                    socket.write('msg1')
                    setTimeout(() => socket.write('msg2'), 50)
                })
                let buf = ''
                socket.on('data', (chunk) => { buf += chunk.toString() })
                setTimeout(() => { socket.destroy(); resolve(buf) }, 300)
            })

            expect(result).toContain('bi:msg1')
            expect(result).toContain('bi:msg2')
        })
    })

    describe('startProxy / stopProxy', () => {
        it('starts a TCP server on specified port and stops it', async () => {
            const { startProxy, stopProxy } = await import('../localhost-proxy.js')

            const server = await startProxy(0) // random port
            const addr = server.address() as net.AddressInfo

            expect(addr.port).toBeGreaterThan(0)
            expect(server.listening).toBe(true)

            stopProxy(server)
            expect(server.listening).toBe(false)
        })
    })

    describe('PROXY_PORT constant', () => {
        it('exports a port number above 1024', async () => {
            const { PROXY_PORT } = await import('../localhost-proxy.js')
            expect(typeof PROXY_PORT).toBe('number')
            expect(PROXY_PORT).toBeGreaterThan(1024)
        })
    })
})
