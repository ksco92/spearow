import type {
    ESLint,
} from 'eslint';

import {
    maxCommentRatioRule,
    maxJsDocProseRule,
    noDocumentedAbsenceRule,
} from './comments';
import {
    maxFunctionLinesRule,
    noConstantAliasRule,
    noSingleUseHelperRule,
    noStatelessWrapperClassRule,
} from './structure';

/**
 * Bundled internal ESLint plugin enforcing code-health, comment-budget, and structure rules.
 */
export const maxLintPlugin: ESLint.Plugin = {
    meta: {
        name: 'max-lint',
    },
    rules: {
        'max-comment-ratio': maxCommentRatioRule,
        'max-function-lines': maxFunctionLinesRule,
        'max-jsdoc-prose': maxJsDocProseRule,
        'no-documented-absence': noDocumentedAbsenceRule,
        'no-single-use-helper': noSingleUseHelperRule,
        'no-constant-alias': noConstantAliasRule,
        'no-stateless-wrapper-class': noStatelessWrapperClassRule,
    },
};
