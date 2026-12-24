export default function countStackFrames(): number {
	// Count V8’s call sites without formatting a stack trace.
	const v8Error = Error as ErrorConstructor & {
		stackTraceLimit: number;
		prepareStackTrace?: (error: Error, frames: unknown[]) => unknown;
	};
	const { prepareStackTrace, stackTraceLimit } = v8Error;

	try {
		v8Error.stackTraceLimit = Number.POSITIVE_INFINITY;
		v8Error.prepareStackTrace = (_, frames) => frames.length;

		return Number(new Error('foo').stack);
	} finally {
		v8Error.prepareStackTrace = prepareStackTrace;
		v8Error.stackTraceLimit = stackTraceLimit;
	}
}
