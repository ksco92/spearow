#!/usr/bin/env node
'use strict';

const { main } = require('../dist/cli');

main().then(
    (code) => {
        process.exitCode = code;
    },
    (error) => {
        const message = error instanceof Error ? error.stack || error.message : String(error);
        process.stderr.write(`max-lint: ${message}\n`);
        process.exitCode = 1;
    },
);
