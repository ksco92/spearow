module.exports = {
    preset: 'ts-jest',
    testEnvironment: 'node',
    testMatch: [
        '<rootDir>/test/**/*.test.ts',
    ],
    transform: {
        '^.+\\.ts$': [
            'ts-jest',
            {
                diagnostics: {
                    ignoreCodes: [
                        151002,
                    ],
                },
            },
        ],
    },
    collectCoverage: true,
    collectCoverageFrom: [
        'src/**/*.ts',
    ],
    coverageThreshold: {
        global: {
            statements: 95,
            branches: 95,
            functions: 95,
            lines: 95,
        },
    },
};
