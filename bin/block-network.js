'use strict';

const http = require('node:http');
const https = require('node:https');
const net = require('node:net');

const ALLOW_ENV = 'MAX_LINT_ALLOW_NETWORK_HOSTS';
const PATCHED = Symbol.for('max-lint.network-blocked');

class NetworkBlockedError extends Error {
    constructor(target) {
        super(
            `Outbound network access to "${target}" is blocked during tests. ` +
            'Mock the network call or add the host to "allowNetworkHosts" in package.json "max-lint".',
        );
        this.name = 'NetworkBlockedError';
    }
}

function normalizeHostname(rawHost) {
    const trimmed = String(rawHost).trim().toLowerCase();
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        return trimmed.slice(1, -1);
    }
    return trimmed;
}

function stripHostPort(rawHost) {
    const trimmed = String(rawHost).trim().toLowerCase();
    if (trimmed.startsWith('[')) {
        const close = trimmed.indexOf(']');
        if (close !== -1) {
            return trimmed.slice(1, close);
        }
    }
    // Only strip ":port" when there is a single colon so bare IPv6 literals stay intact.
    const colon = trimmed.indexOf(':');
    if (colon !== -1 && trimmed.indexOf(':', colon + 1) === -1) {
        return trimmed.slice(0, colon);
    }
    return trimmed;
}

function getAllowedHosts() {
    const raw = process.env[ALLOW_ENV];
    if (!raw) {
        return new Set();
    }
    try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) {
            return new Set();
        }
        return new Set(
            parsed
                .filter((entry) => typeof entry === 'string' && entry.trim().length > 0)
                .map((entry) => normalizeHostname(entry)),
        );
    } catch {
        return new Set();
    }
}

function isHostAllowed(host) {
    if (!host) {
        return false;
    }
    return getAllowedHosts().has(normalizeHostname(host));
}

function isUrlLike(value) {
    return (
        value instanceof URL ||
        (value !== null &&
            typeof value === 'object' &&
            typeof value.href === 'string' &&
            typeof value.hostname === 'string')
    );
}

function parseUrlSafe(raw) {
    try {
        return new URL(raw);
    } catch {
        return null;
    }
}

function checkNetConnect(args) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (typeof first === 'string' && !/^\d+$/.test(first)) {
        return;
    }
    if (first !== null && typeof first === 'object') {
        if (typeof first.path === 'string' && first.path.length > 0) {
            return;
        }
        const host = first.host || 'localhost';
        const target = first.port != null ? `${host}:${first.port}` : host;
        if (!isHostAllowed(stripHostPort(host))) {
            throw new NetworkBlockedError(target);
        }
        return;
    }
    const port = first;
    const host = typeof args[1] === 'string' ? args[1] : 'localhost';
    const target = port != null ? `${host}:${port}` : host;
    if (!isHostAllowed(stripHostPort(host))) {
        throw new NetworkBlockedError(target);
    }
}

function resolveRequestTarget(args) {
    const first = args[0];
    let url = null;
    let rawTarget = null;
    let options = null;

    if (typeof first === 'string') {
        rawTarget = first;
        url = parseUrlSafe(first);
        if (args[1] !== null && typeof args[1] === 'object') {
            options = args[1];
        }
    } else if (isUrlLike(first)) {
        url = first;
        rawTarget = first.href;
        if (args[1] !== null && typeof args[1] === 'object') {
            options = args[1];
        }
    } else if (first !== null && typeof first === 'object') {
        options = first;
    }

    if (
        options !== null &&
        typeof options.socketPath === 'string' &&
        options.socketPath.length > 0 &&
        rawTarget === null &&
        options.port == null
    ) {
        return null;
    }

    let hostname = '';
    if (options !== null && typeof options.hostname === 'string' && options.hostname.length > 0) {
        hostname = normalizeHostname(options.hostname);
    } else if (options !== null && typeof options.host === 'string' && options.host.length > 0) {
        hostname = stripHostPort(options.host);
    } else if (url !== null) {
        hostname = normalizeHostname(url.hostname);
    } else if (rawTarget === null) {
        hostname = 'localhost';
    }

    let display = hostname;
    if (rawTarget !== null) {
        display = rawTarget;
    } else if (options !== null && options.port != null) {
        display = `${hostname}:${options.port}`;
    } else if (options !== null && typeof options.host === 'string' && options.host.length > 0) {
        display = options.host;
    }

    return {
        hostname,
        display,
    };
}

function assertRequestAllowed(args) {
    const resolved = resolveRequestTarget(args);
    if (resolved !== null && !isHostAllowed(resolved.hostname)) {
        throw new NetworkBlockedError(resolved.display);
    }
}

function wrapHttpModule(mod) {
    if (!mod.request[PATCHED]) {
        const originalRequest = mod.request;
        const wrappedRequest = function blockedRequest(...args) {
            assertRequestAllowed(args);
            return originalRequest.apply(this, args);
        };
        wrappedRequest[PATCHED] = true;
        mod.request = wrappedRequest;
    }
    if (!mod.get[PATCHED]) {
        const originalGet = mod.get;
        const wrappedGet = function blockedGet(...args) {
            assertRequestAllowed(args);
            return originalGet.apply(this, args);
        };
        wrappedGet[PATCHED] = true;
        mod.get = wrappedGet;
    }
}

function resolveFetchTarget(input) {
    if (typeof input === 'string') {
        return input;
    }
    if (isUrlLike(input)) {
        return input.href;
    }
    if (input !== null && typeof input === 'object' && typeof input.url === 'string') {
        return input.url;
    }
    return String(input);
}

function installNetworkBlocker() {
    if (!net.Socket.prototype.connect[PATCHED]) {
        const originalConnect = net.Socket.prototype.connect;
        const wrappedConnect = function blockedConnect(...args) {
            checkNetConnect(args);
            return originalConnect.apply(this, args);
        };
        wrappedConnect[PATCHED] = true;
        net.Socket.prototype.connect = wrappedConnect;
    }

    wrapHttpModule(http);
    wrapHttpModule(https);

    if (typeof globalThis.fetch === 'function' && !globalThis.fetch[PATCHED]) {
        const originalFetch = globalThis.fetch;
        const wrappedFetch = function blockedFetch(input, init) {
            const target = resolveFetchTarget(input);
            const url = parseUrlSafe(target);
            const hostname = url !== null ? normalizeHostname(url.hostname) : '';
            if (!isHostAllowed(hostname)) {
                return Promise.reject(new NetworkBlockedError(target));
            }
            return originalFetch.call(this, input, init);
        };
        wrappedFetch[PATCHED] = true;
        globalThis.fetch = wrappedFetch;
    }
}

installNetworkBlocker();

module.exports = {
    NetworkBlockedError,
};
