import { defineConfig } from 'vite-plus/test/config';

export default defineConfig({
	test: {
		reporters: ['verbose'],
		taskTitleValueFormatTruncate: 0,
		watch: false,
	},
});
