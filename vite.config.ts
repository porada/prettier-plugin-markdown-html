import {
	configCoreTestFiles,
	defineOxlintConfig,
} from '@standard-config/oxlint';
import { configStylisticTestFiles } from '@standard-config/oxlint-stylistic';
import { defineConfig, parseSync } from 'vite-plus';

const COVERAGE_DIRECTIVE =
	/^v8\s+ignore\s+(?:else|file|if|next(?:\s+\d+)?|start|stop)(?:\s*--\s*@preserve)?$/u;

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
		// Without this step, the bundler would keep coverage directives as
		// annotations or legal comments.
		plugins: [
			{
				name: 'omit-coverage-directives',
				transform: {
					filter: { code: /v8\s+ignore/ },
					handler(code, id, { magicString }) {
						const { comments } = parseSync(id, code);

						for (const { end, start, type, value } of comments) {
							const text =
								type === 'Block'
									? value.replaceAll(/^\*|\*$/gu, '')
									: value;

							if (!COVERAGE_DIRECTIVE.test(text.trim())) {
								continue;
							}

							// Preserve token boundaries and line breaks.
							const space = code
								.slice(start, end)
								.replaceAll(/\S/gu, ' ');
							magicString!.overwrite(start, end, space);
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
