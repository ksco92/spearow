'use strict';

if (process.env.NODE_ENV == null) {
    process.env.NODE_ENV = 'test';
}

const { run } = require('jest');

run(process.argv.slice(2));
