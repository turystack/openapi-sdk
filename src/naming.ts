/** What a naming override sees for one operation, straight from the document. */
export type NamingOperation = {
	/** HTTP method, lowercase. */
	method: string
	operationId?: string
	path: string
	/** First tag; `undefined` puts the operation on the root of the SDK. */
	tag?: string
}

export type Naming = {
	/** Receives the default so an override can adjust it instead of starting over. */
	method?: (operation: NamingOperation, fallback: string) => string
	namespace?: (tag: string, fallback: string) => string
}

function lowerFirst(word: string): string {
	const run = /^[A-Z]+/.exec(word)?.[0] ?? ''

	if (run.length === word.length) {
		return word.toLowerCase()
	}

	if (run.length <= 1) {
		return word.charAt(0).toLowerCase() + word.slice(1)
	}

	// `HTTPStatus` → `httpStatus`: the last capital of the run opens the next word.
	const runEndsBeforeLowercase = /[a-z]/.test(word.charAt(run.length))
	const keep = runEndsBeforeLowercase ? run.length - 1 : run.length

	return word.slice(0, keep).toLowerCase() + word.slice(keep)
}

function upperFirst(word: string): string {
	return word.charAt(0).toUpperCase() + word.slice(1)
}

/** `coupon codes` → `couponCodes`, `user-profile` → `userProfile`, `OAuth` → `oAuth`. */
export function camelCase(value: string): string {
	return value
		.split(/[^A-Za-z0-9]+/)
		.filter(Boolean)
		.map((word, index) => (index === 0 ? lowerFirst(word) : upperFirst(word)))
		.join('')
}

/** NestJS names operations `<Class>Controller_<method>` unless told otherwise. */
function stripControllerPrefix(operationId: string): string {
	return (
		/^[A-Za-z0-9]*Controller[_.-](.+)$/.exec(operationId)?.[1] ?? operationId
	)
}

/** `get /coupons/{id}` → `getCouponsById`. */
export function nameFromPath(method: string, path: string): string {
	const words = path
		.split('/')
		.filter(Boolean)
		.map((segment) => {
			const isParameter = segment.startsWith('{')

			return isParameter ? `By ${segment.slice(1, -1)}` : segment
		})

	return camelCase(
		[
			method,
			...words,
		].join(' '),
	)
}

export function defaultNamespace(tag: string): string {
	return camelCase(tag)
}

/**
 * `operationId` when there is one, otherwise method + path. `relativePath` is
 * the path without the prefix every path shares (`/api/v1`), so a derived name
 * does not repeat it.
 */
export function defaultMethod(
	operation: NamingOperation,
	relativePath: string,
): string {
	return operation.operationId
		? camelCase(stripControllerPrefix(operation.operationId))
		: nameFromPath(operation.method, relativePath)
}

/**
 * Keys that change what the object is: `__proto__` in a literal sets the
 * prototype, and a `then` makes the SDK a thenable, so returning it from an
 * async function would call the operation.
 */
const RESERVED = new Set([
	'__proto__',
	'then',
])

/** A key the generated object literal can hold and `sdk.a.b` can reach. */
export function isValidName(name: string): boolean {
	const isIdentifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)

	if (!isIdentifier) {
		return false
	}

	const reserved = RESERVED.has(name)

	return !reserved
}
