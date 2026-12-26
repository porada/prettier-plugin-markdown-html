import type { AST } from '../types/index.ts';

type ErrorDetails = {
	cause?: unknown;
	position?: AST.Point | undefined;
	reason?: string;
	vendorMessage?: string;
};

const PLUGIN_PREFIX = '[prettier-plugin-markdown-html]';

// Track the plugin’s errors that report failures of Prettier’s HTML formatter.
const formatterFailures = new WeakSet<Error>();

// Layout rule violations may identify a specific HTML node.
const layoutNodes = new WeakMap<Error, AST.HTMLNode>();

/**
 * Reports a layout error when formatting would change how the Markdown reads.
 */
export function reportUnsafeLayout(node?: AST.HTMLNode): never {
	throw createLayoutError(node);
}

/**
 * Creates a layout error for the given node so each failure keeps its location
 * when several blocks share a retry.
 */
export function createLayoutError(node?: AST.HTMLNode): Error {
	const error = createError(Error, 'Unsafe Markdown layout', {
		position: node?.position?.start,
	});

	if (node) {
		layoutNodes.set(error, node);
	}

	return error;
}

/**
 * Returns the HTML node identified by a layout rule violation.
 */
export function getLayoutNode(error: unknown): AST.HTMLNode | undefined {
	return error instanceof Error ? layoutNodes.get(error) : undefined;
}

/**
 * Returns the HTML formatter’s diagnostic without a position or code frame
 * relative to the HTML fragment.
 */
export function describeFormatterError(cause: unknown): string {
	const message = cause instanceof Error ? cause.message : String(cause);
	const frame =
		cause instanceof Error && 'codeFrame' in cause
			? cause.codeFrame
			: undefined;
	const description =
		typeof frame === 'string' && message.endsWith(`\n${frame}`)
			? message.slice(0, -frame.length - 1)
			: message;
	const [diagnostic] = description.split(/\r?\n(?=[ \t]*>?[ \t]*\d+ \|)/, 1);
	return diagnostic!.replace(/[ \t]*\(\d+:\d+\)$/m, '');
}

/**
 * Throws an error for a failure of Prettier’s HTML formatter.
 */
export function reportFormatterFailure(
	details: Pick<ErrorDetails, 'cause' | 'position'>
): never {
	const { cause } = details;
	const error = createError(
		cause instanceof SyntaxError ? SyntaxError : Error,
		'Failed to format HTML with Prettier',
		details
	);

	formatterFailures.add(error);
	throw error;
}

/**
 * Returns the error if it reports a failure of Prettier’s HTML formatter.
 */
export function getFormatterFailure(
	error: unknown
): (Error & { loc?: { start: AST.Point } }) | undefined {
	return error instanceof Error && formatterFailures.has(error)
		? error
		: undefined;
}

/**
 * Describes a rejected region and names its Markdown file when supplied.
 */
export function describeRejectedRegion(
	details: ErrorDetails,
	filepath?: string
): string {
	return createMessage('Skipped HTML formatting', details, filepath);
}

/**
 * Reports a region’s fallback to plain Prettier as an error in debug mode.
 */
export function reportRejectedRegion(details: ErrorDetails): never {
	throw createError(Error, '`PRETTIER_DEBUG` stopped formatting', details);
}

/**
 * Keeps the cause and gives Prettier the Markdown position when available.
 */
function createError(
	ErrorClass: ErrorConstructor | SyntaxErrorConstructor,
	summary: string,
	details: ErrorDetails
): Error {
	const { cause, position } = details;
	const error = new ErrorClass(createMessage(summary, details), { cause });

	if (position) {
		// Prettier’s CLI omits the stack trace when an error has a `loc`.
		Object.defineProperty(error, 'loc', {
			value: { start: { column: position.column, line: position.line } },
		});
	}

	return error;
}

/**
 * Keeps the plugin’s explanation on one line and separates a vendor diagnostic
 * from it with a blank line.
 */
function createMessage(
	summary: string,
	{ position, reason, vendorMessage }: ErrorDetails,
	filepath?: string
): string {
	let message = `${PLUGIN_PREFIX} ${summary}`;

	if (filepath) {
		message += ` in \`${filepath}\``;
	}

	if (position) {
		message += ` (${position.line}:${position.column})`;
	}

	if (reason) {
		message += `. ${reason}`;
	}

	if (vendorMessage) {
		message += `:\n\n${vendorMessage}`;
	}

	return message;
}
