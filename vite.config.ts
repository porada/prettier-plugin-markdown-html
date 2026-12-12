import {
	configCoreTestFiles,
	defineOxlintConfig,
} from '@standard-config/oxlint';
import { configStylisticTestFiles } from '@standard-config/oxlint-stylistic';
import { defineConfig, parseSync } from 'vite-plus';

export default defineConfig({
	test: {
		coverage: {
			exclude: [
				/* prettier-ignore */
				'**/coverage/**',
				'**/dist/**',
			],
			enabled: true,
			reporter: [
				/* prettier-ignore */
				'json',
				['text', { skipFull: true }],
			],
			thresholds: {
				100: true,
			},
		},
		silent: 'passed-only',
		taskTitleValueFormatTruncate: 0,
		typecheck: {
			enabled: true,
		},
	},
	lint: defineOxlintConfig({
		rules: {
			'typescript/no-unsafe-assignment': 'off',
		},
		overrides: [
			{
				files: [
					/* prettier-ignore */
					'*.bench.ts',
					'tests/utilities/**/*.ts',
				],
				rules: {
					...configCoreTestFiles.rules,
					...configStylisticTestFiles.rules,
				},
			},
		],
	}),
	pack: {
		// The bundler groups coverage directives with pure annotations.
		plugins: [
			{
				name: 'omit-coverage-directives',
				transform: {
					filter: { code: /v8 ignore/ },
					handler(code, id, { magicString }) {
						const { comments } = parseSync(id, code);

						for (const { end, start, value } of comments) {
							if (value.trimStart().startsWith('v8 ignore ')) {
								magicString!.remove(start, end);
							}
						}

						return { code: magicString };
					},
				},
			},
		],
		deps: {
			neverBundle: true,
		},
		entry: 'src/index.ts',
		failOnWarn: true,
		outputOptions: {
			comments: {
				annotation: true,
				jsdoc: false,
				legal: true,
			},
		},
		publint: true,
	},
	staged: {
		'*': [
			() => 'pnpm install --frozen-lockfile --ignore-scripts',
			() => 'pnpm build',
			'prettier --ignore-unknown --write',
			() => 'pnpm prepack',
		],
	},
});
