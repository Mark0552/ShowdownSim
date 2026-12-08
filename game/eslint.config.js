import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

// Deliberately small: the hooks rules plus a handful of checks that are
// almost always real defects and that `tsc` does not report. Style and
// `any` policing are out of scope — the type checker and review cover those.
export default tseslint.config(
    { ignores: ['dist/**', 'coverage/**', 'public/**'] },
    {
        files: ['**/*.{ts,tsx}'],
        languageOptions: {
            // Syntax-only parsing (no `project`): none of the rules below need
            // type information, and it keeps `npm run lint` fast.
            parser: tseslint.parser,
            parserOptions: { ecmaFeatures: { jsx: true } },
        },
        plugins: {
            '@typescript-eslint': tseslint.plugin,
            'react-hooks': reactHooks,
        },
        rules: {
            'react-hooks/rules-of-hooks': 'error',
            'react-hooks/exhaustive-deps': 'warn',

            'no-cond-assign': 'error',
            'no-constant-binary-expression': 'error',
            'no-debugger': 'error',
            'no-dupe-else-if': 'error',
            'no-self-assign': 'error',
            'no-unsafe-optional-chaining': 'error',
            'use-isnan': 'error',

            // tsconfig leaves noUnusedLocals off, so this is the only signal
            // for dead locals and imports. A leading underscore opts out.
            '@typescript-eslint/no-unused-vars': ['warn', {
                args: 'after-used',
                argsIgnorePattern: '^_',
                varsIgnorePattern: '^_',
                caughtErrors: 'none',
                ignoreRestSiblings: true,
            }],
        },
    },
);
