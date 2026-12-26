import {
    spawnSync,
} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
    runTests,
} from '../src/test-step';
import {
    cleanupTempDirs,
    createTempDir,
    createTempProject,
    makeConfig,
    withCapturedStdio,
} from './helpers';

jest.setTimeout(20000);

const BLOCK_NETWORK_SCRIPT = path.resolve(__dirname, '..', 'bin', 'block-network.js');

interface ProbeResult {
    status: number | null;
    stdout: string;
    stderr: string;
}

function runProbe(scriptBody: string, allowEnv?: string): ProbeResult {
    const dir = createTempDir('max-lint-net-probe-');
    const scriptPath = path.join(dir, 'probe.js');
    fs.writeFileSync(
        scriptPath,
        [
            "'use strict';",
            `const { NetworkBlockedError } = require(${JSON.stringify(BLOCK_NETWORK_SCRIPT)});`,
            'const http = require("node:http");',
            'const https = require("node:https");',
            'const net = require("node:net");',
            '(async () => {',
            scriptBody,
            '})().catch((err) => {',
            '    console.error(JSON.stringify({ name: err.name, message: err.message }));',
            '    process.exit(1);',
            '});',
            '',
        ].join('\n'),
        'utf8',
    );
    const env: NodeJS.ProcessEnv = {
        ...process.env,
    };
    if (allowEnv === undefined) {
        delete env.MAX_LINT_ALLOW_NETWORK_HOSTS;
    } else {
        env.MAX_LINT_ALLOW_NETWORK_HOSTS = allowEnv;
    }
    const result = spawnSync(process.execPath, [
        scriptPath,
    ], {
        encoding: 'utf8',
        env,
        timeout: 10000,
    });
    return {
        status: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
    };
}

afterEach(cleanupTempDirs);

describe('bin/block-network.js blocking', () => {
    it.each([
        [
            'net.connect with port and host',
            "net.connect(80, 'example.com');",
            'example.com:80',
        ],
        [
            'net.connect with numeric port string',
            "net.connect('80', 'example.com');",
            'example.com:80',
        ],
        [
            'net.connect with options host and port',
            "net.connect({ host: 'example.com', port: 443 });",
            'example.com:443',
        ],
        [
            'net.connect with port only defaults to localhost',
            'net.connect({ port: 8080 });',
            'localhost:8080',
        ],
        [
            'net.Socket.prototype.connect with normalized array options',
            "new net.Socket().connect([{ host: 'example.com', port: 9000 }]);",
            'example.com:9000',
        ],
        [
            'http.request with URL string',
            "http.request('http://example.com/data');",
            'http://example.com/data',
        ],
        [
            'http.get with URL object',
            "http.get(new URL('http://example.com/items'));",
            'http://example.com/items',
        ],
        [
            'http.request with options overriding URL hostname',
            "http.request('http://127.0.0.1/data', { hostname: 'override.example.com' });",
            'http://127.0.0.1/data',
        ],
        [
            'http.request with empty options defaults to localhost',
            'http.request({});',
            'localhost',
        ],
        [
            'http.request with invalid URL string fails closed',
            "http.request('not-a-valid-url');",
            'not-a-valid-url',
        ],
        [
            'https.request with hostname and port',
            "https.request({ hostname: 'api.example.com', port: 443, path: '/' });",
            'api.example.com:443',
        ],
        [
            'https.request with bracketed IPv6 host and port',
            "https.request({ host: '[::1]:8443', path: '/' });",
            '[::1]:8443',
        ],
        [
            'https.get with URL string',
            "https.get('https://example.com/health');",
            'https://example.com/health',
        ],
        [
            'global fetch with string URL',
            "await fetch('https://example.com/api');",
            'https://example.com/api',
        ],
        [
            'global fetch with URL object',
            "await fetch(new URL('https://example.com/url'));",
            'https://example.com/url',
        ],
        [
            'global fetch with Request-like object',
            "await fetch({ url: 'https://example.com/req' });",
            'https://example.com/req',
        ],
    ])('blocks %s by default with NetworkBlockedError', (_label, snippet, expectedTarget) => {
        const res = runProbe(snippet);

        expect(res.status).toBe(1);
        const parsed = JSON.parse(res.stderr.trim()) as {
            name: string;
            message: string;
        };
        expect(parsed.name).toBe('NetworkBlockedError');
        expect(parsed.message).toContain(expectedTarget);
        expect(parsed.message).toContain('allowNetworkHosts');
    });

    it.each([
        'not-json',
        '"127.0.0.1"',
        '[]',
    ])('fails closed when MAX_LINT_ALLOW_NETWORK_HOSTS is %s', (envValue) => {
        const res = runProbe("http.request('http://127.0.0.1:80/test');", envValue);

        expect(res.status).toBe(1);
        expect(res.stderr).toContain('NetworkBlockedError');
    });

    it('keeps patching idempotent when required twice', () => {
        const res = runProbe([
            'const before = net.Socket.prototype.connect;',
            `require(${JSON.stringify(BLOCK_NETWORK_SCRIPT)});`,
            'if (net.Socket.prototype.connect !== before) throw new Error("double wrapped");',
            'console.log("ok");',
        ].join('\n'));

        expect(res.status).toBe(0);
        expect(res.stdout.trim()).toBe('ok');
    });
});

describe('bin/block-network.js allowances', () => {
    it('allows Unix domain sockets via net.connect path, options.path, and http.request socketPath', () => {
        const dir = createTempDir('max-lint-unix-');
        const sockPath = path.join(dir, 'echo.sock');
        const res = runProbe([
            'const sockPath = ' + JSON.stringify(sockPath) + ';',
            'const server = http.createServer((_req, resp) => { resp.end("unix-ok"); });',
            'await new Promise((resolve) => server.listen(sockPath, resolve));',
            'try {',
            '    const raw1 = await new Promise((resolve, reject) => {',
            '        const sock = net.connect(sockPath);',
            '        sock.on("connect", () => { sock.end(); resolve("path-ok"); });',
            '        sock.on("error", reject);',
            '    });',
            '    const raw2 = await new Promise((resolve, reject) => {',
            '        const sock = net.connect({ path: sockPath });',
            '        sock.on("connect", () => { sock.end(); resolve("opt-ok"); });',
            '        sock.on("error", reject);',
            '    });',
            '    const body = await new Promise((resolve, reject) => {',
            '        const req = http.request({ socketPath: sockPath, path: "/" }, (resp) => {',
            '            let out = "";',
            '            resp.on("data", (chunk) => { out += chunk; });',
            '            resp.on("end", () => resolve(out));',
            '        });',
            '        req.on("error", reject);',
            '        req.end();',
            '    });',
            '    console.log(JSON.stringify({ raw1, raw2, body }));',
            '} finally {',
            '    server.close();',
            '}',
        ].join('\n'));

        expect(res.status).toBe(0);
        expect(JSON.parse(res.stdout.trim())).toEqual({
            raw1: 'path-ok',
            raw2: 'opt-ok',
            body: 'unix-ok',
        });
    });

    it('allows explicitly allowlisted hosts case-insensitively while blocking unlisted hosts', () => {
        const res = runProbe(
            [
                'const server = http.createServer((_req, resp) => { resp.end("loopback-ok"); });',
                "await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));",
                'const { port } = server.address();',
                'try {',
                '    const fetched = await (await fetch(`http://127.0.0.1:${port}/`)).text();',
                '    const reqBody = await new Promise((resolve, reject) => {',
                "        const req = http.get({ hostname: '127.0.0.1', port, path: '/' }, (resp) => {",
                '            let out = "";',
                '            resp.on("data", (chunk) => { out += chunk; });',
                '            resp.on("end", () => resolve(out));',
                '        });',
                '        req.on("error", reject);',
                '    });',
                '    let blocked = false;',
                '    try {',
                "        http.request('http://example.com/');",
                '    } catch (err) {',
                '        blocked = err instanceof NetworkBlockedError;',
                '    }',
                '    console.log(JSON.stringify({ fetched, reqBody, blocked }));',
                '} finally {',
                '    server.close();',
                '}',
            ].join('\n'),
            JSON.stringify([
                '127.0.0.1',
                'LOCALHOST',
            ]),
        );

        expect(res.status).toBe(0);
        expect(JSON.parse(res.stdout.trim())).toEqual({
            fetched: 'loopback-ok',
            reqBody: 'loopback-ok',
            blocked: true,
        });
    });

    it('enforces blocking and allowNetworkHosts end-to-end inside runTests', async () => {
        const cjsTsconfig = JSON.stringify({
            compilerOptions: {
                strict: true,
                target: 'ES2022',
                module: 'CommonJS',
            },
        });
        const cwd = createTempProject(
            undefined,
            {
                'tsconfig.json': cjsTsconfig,
                'types/node-http.d.ts': [
                    "declare module 'node:http' {",
                    '    export interface IncomingMessage {}',
                    '    export interface ServerResponse { end(chunk: string): void; }',
                    '    export interface Server {',
                    '        listen(port: number, host: string, cb: () => void): void;',
                    '        address(): { port: number };',
                    '        close(): void;',
                    '    }',
                    '    export function createServer(cb: (req: IncomingMessage, res: ServerResponse) => void): Server;',
                    '}',
                    'declare function fetch(url: string): Promise<{ text(): Promise<string> }>;',
                    '',
                ].join('\n'),
                'src/ping.ts': 'export const ok = (): number => 1;\n',
                'test/ping.test.ts': [
                    'declare function it(name: string, fn: () => Promise<void>): void;',
                    'declare function expect(actual: unknown): { toBe(expected: unknown): void };',
                    "import * as http from 'node:http';",
                    "import { ok } from '../src/ping';",
                    "it('calls loopback server', async () => {",
                    '    const server = http.createServer((_req, res) => { res.end("hi"); });',
                    "    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));",
                    '    const addr = server.address() as { port: number };',
                    '    try {',
                    '        const resp = await fetch(`http://127.0.0.1:${String(addr.port)}/`);',
                    '        expect(await resp.text()).toBe("hi");',
                    '        expect(ok()).toBe(1);',
                    '    } finally {',
                    '        server.close();',
                    '    }',
                    '});',
                    '',
                ].join('\n'),
            },
            'max-lint-net-e2e-',
        );

        const blocked = await withCapturedStdio(() => runTests(makeConfig(), cwd));
        expect(blocked.result).toBe(1);
        expect(blocked.stdout + blocked.stderr).toContain('NetworkBlockedError');

        const allowed = await withCapturedStdio(() =>
            runTests(
                makeConfig({
                    allowNetworkHosts: [
                        '127.0.0.1',
                    ],
                }),
                cwd,
            ),
        );
        expect(allowed.result).toBe(0);
    });
});
