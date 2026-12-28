/**
 * Runtime of a generated SDK.
 *
 * Copied verbatim into every SDK `@turystack/openapi-sdk` writes, so it imports
 * nothing: the generated code runs on `fetch` alone, in the browser and in Node.
 */

// Derived from `RequestInit` rather than named directly: `HeadersInit` and
// friends are DOM globals, and a Node project without the DOM lib lacks them.
type HeadersInit = NonNullable<RequestInit['headers']>
type BodyInit = NonNullable<RequestInit['body']>
type RequestCredentials = NonNullable<RequestInit['credentials']>

/** `data` resolves the success body and throws on any other status; `result` never throws for a status. */
export type Returns = 'data' | 'result'

export type HeadersSource =
	| HeadersInit
	| (() => HeadersInit | Promise<HeadersInit>)

export type ClientConfig<R extends Returns = 'data'> = {
	/** Prepended to every operation path, e.g. `https://api.example.com` or `/api`. */
	baseURL: string
	returns?: R
	/** Sent on every request; a function is called per request. */
	headers?: HeadersSource
	credentials?: RequestCredentials
	/** Replaces the global `fetch`. */
	fetch?: typeof fetch
}

/** Per-call `fetch` options; `method` and `body` come from the operation. */
export type CallInit = Omit<RequestInit, 'body' | 'method'>

export type BodyKind = 'json' | 'form-data' | 'urlencoded' | 'raw'

export type ParameterStyle = {
	style?: 'form' | 'spaceDelimited' | 'pipeDelimited' | 'deepObject'
	explode?: boolean
}

/** Anything with a `parse` method: the generated zod schemas, structurally. */
export type Validator = {
	parse: (value: unknown) => unknown
}

export type Operation = {
	method: string
	path: string
	body?: BodyKind
	/** Only the query parameters whose serialization is not `form` + `explode`. */
	query?: Record<string, ParameterStyle>
	/** Non-2xx statuses the document declares, `default` included. */
	errors?: string[]
	validate?: {
		body?: Validator
		/** Success (2xx) bodies, by status, range (`2XX`) or `default`. */
		responses?: Record<string, Validator>
		/** Non-2xx bodies, by status, range (`4XX`) or `default`; unchecked when absent. */
		errors?: Record<string, Validator>
		/** A checked body may not carry keys its validator would strip; it resolves as sent. */
		strict?: boolean
	}
}

type Input = {
	body?: unknown
	path?: unknown
	query?: unknown
	headers?: unknown
}

type StatusOf<K> = K extends `${infer N extends number}` ? N : number

type SuccessKey<T> = Extract<keyof T, `2${string}`>

type HasSuccess<T> = [
	SuccessKey<T>,
] extends [
	never,
]
	? false
	: true

type DefaultBody<T> = 'default' extends keyof T ? T['default'] : unknown

/**
 * The body a success can carry. Without a declared 2xx, any 2xx is covered by
 * `default`, or is unknown when there is none.
 */
export type SuccessBody<T> =
	HasSuccess<T> extends true ? T[SuccessKey<T>] : DefaultBody<T>

/** Union of the bodies every declared non-2xx status (and `default`) can carry. */
export type ErrorBody<T> = {
	[K in keyof T]: K extends `2${string}` ? never : T[K]
}[keyof T]

type Success<T> =
	HasSuccess<T> extends true
		?
				| {
						[K in SuccessKey<T>]: {
							ok: true
							status: StatusOf<K>
							data: T[K]
							response: Response
						}
				  }[SuccessKey<T>]
				// A 2xx the document does not name still resolves as a success.
				| {
						ok: true
						status: number
						data: SuccessBody<T>
						response: Response
				  }
		: {
				ok: true
				status: number
				data: DefaultBody<T>
				response: Response
			}

type Failure<T> = {
	[K in Exclude<keyof T, SuccessKey<T>>]: {
		ok: false
		status: StatusOf<K>
		error: T[K]
		response: Response
	}
}[Exclude<keyof T, SuccessKey<T>>]

/**
 * Every outcome the document declares, discriminated by `ok` and `status`. A
 * non-2xx status it does not declare throws instead, so this union is all a
 * call can resolve to.
 */
export type Result<T> = Success<T> | Failure<T>

export type Output<T, R extends Returns> = R extends 'result'
	? Result<T>
	: SuccessBody<T>

/** The argument list of an operation: the input is optional when nothing in it is required. */
export type OperationArguments<O> = {} extends O
	? [
			input?: O,
			init?: CallInit,
		]
	: [
			input: O,
			init?: CallInit,
		]

/**
 * Thrown for a non-2xx status with `returns: 'data'`, and for a non-2xx status
 * the document does not declare with `returns: 'result'`.
 */
export class SdkError extends Error {
	readonly status: number
	readonly body: unknown
	readonly response: Response

	constructor(operation: Operation, response: Response, body: unknown) {
		super(
			`${operation.method} ${operation.path} failed with status ${response.status}`,
		)
		this.name = 'SdkError'
		this.status = response.status
		this.body = body
		this.response = response
	}
}

/**
 * Thrown when a checked response breaks the document: an error body that does
 * not match its schema, or, in strict mode, any checked body that does not
 * match or carries keys the document does not declare.
 */
export class SdkValidationError extends Error {
	readonly status: number
	readonly body: unknown
	readonly response: Response
	/** One line per problem, `path: message`; `(root)` names the body itself. */
	readonly issues: string[]

	constructor(
		operation: Operation,
		response: Response,
		body: unknown,
		issues: string[],
		cause?: unknown,
	) {
		super(
			`${operation.method} ${operation.path} answered ${response.status} with a body the document does not allow:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`,
			cause === undefined
				? undefined
				: {
						cause,
					},
		)
		this.name = 'SdkValidationError'
		this.status = response.status
		this.body = body
		this.response = response
		this.issues = issues
	}
}

const NO_CONTENT = new Set([
	204,
	205,
	304,
])

/** A plain object to spread into fields; a Date is a scalar, not a record. */
function isRecord(value: unknown): value is Record<string, unknown> {
	if (typeof value !== 'object' || value === null) {
		return false
	}

	const isArray = Array.isArray(value)

	if (isArray) {
		return false
	}

	return !(value instanceof Date)
}

function scalar(value: unknown): string {
	if (value instanceof Date) {
		return value.toISOString()
	}

	// An object where the document expects a scalar (an array of objects in
	// the query, say) has no standard form; JSON beats `[object Object]`.
	return typeof value === 'object' && value !== null
		? JSON.stringify(value)
		: String(value)
}

function buildPath(operation: Operation, pathParameters: unknown): string {
	const isParameterRecord = isRecord(pathParameters)
	const values = isParameterRecord ? pathParameters : {}

	return operation.path.replace(/\{([^}]+)\}/g, (_, name: string) => {
		const value = values[name]

		if (value === undefined || value === null) {
			throw new Error(
				`Missing path parameter "${name}" for ${operation.method} ${operation.path}`,
			)
		}

		return encodeURIComponent(scalar(value))
	})
}

const DELIMITERS = {
	form: ',',
	pipeDelimited: '|',
	spaceDelimited: ' ',
} as const

/** OpenAPI query serialization; `form` + `explode` is the default. */
export function buildQuery(
	query: unknown,
	styles: Record<string, ParameterStyle> = {},
): string {
	const isQueryRecord = isRecord(query)

	if (!isQueryRecord) {
		return ''
	}

	const searchParameters = new URLSearchParams()

	for (const [key, value] of Object.entries(query)) {
		if (value === undefined || value === null) {
			continue
		}

		const style = styles[key]?.style ?? 'form'
		const explode = styles[key]?.explode ?? style === 'form'
		const isList = Array.isArray(value)

		if (isList) {
			const items = value.filter((item) => item !== undefined && item !== null)

			if (explode && style === 'form') {
				for (const item of items) {
					searchParameters.append(key, scalar(item))
				}
			} else if (style !== 'deepObject') {
				searchParameters.append(key, items.map(scalar).join(DELIMITERS[style]))
			}

			continue
		}

		const isNestedRecord = isRecord(value)

		if (!isNestedRecord) {
			searchParameters.append(key, scalar(value))
			continue
		}

		const entries = Object.entries(value).filter(
			([, item]) => item !== undefined && item !== null,
		)

		if (style === 'deepObject') {
			for (const [name, item] of entries) {
				searchParameters.append(`${key}[${name}]`, scalar(item))
			}
		} else if (explode) {
			for (const [name, item] of entries) {
				searchParameters.append(name, scalar(item))
			}
		} else {
			searchParameters.append(
				key,
				entries
					.flatMap(([name, item]) => [
						name,
						scalar(item),
					])
					.join(','),
			)
		}
	}

	const text = searchParameters.toString()

	return text ? `?${text}` : ''
}

function isPassThrough(body: unknown): boolean {
	const isReadyMade =
		typeof body === 'string' ||
		body instanceof Blob ||
		body instanceof FormData ||
		body instanceof URLSearchParams ||
		body instanceof ArrayBuffer

	if (isReadyMade) {
		return true
	}

	const isBufferView = ArrayBuffer.isView(body)

	if (isBufferView) {
		return true
	}

	return typeof ReadableStream !== 'undefined' && body instanceof ReadableStream
}

function toFormData(body: unknown): FormData {
	const form = new FormData()
	const isBodyRecord = isRecord(body)

	for (const [key, value] of Object.entries(isBodyRecord ? body : {})) {
		const isList = Array.isArray(value)
		const items = isList
			? value
			: [
					value,
				]

		for (const item of items) {
			if (item === undefined || item === null) {
				continue
			}

			if (item instanceof Blob) {
				form.append(key, item)
				continue
			}

			const isNestedRecord = isRecord(item)

			if (isNestedRecord) {
				form.append(key, JSON.stringify(item))
			} else {
				form.append(key, scalar(item))
			}
		}
	}

	return form
}

function toSearchParameters(body: unknown): URLSearchParams {
	const searchParameters = new URLSearchParams()
	const isBodyRecord = isRecord(body)

	for (const [key, value] of Object.entries(isBodyRecord ? body : {})) {
		const isList = Array.isArray(value)
		const items = isList
			? value
			: [
					value,
				]

		for (const item of items) {
			if (item !== undefined && item !== null) {
				searchParameters.append(key, scalar(item))
			}
		}
	}

	return searchParameters
}

function encodeBody(
	kind: BodyKind | undefined,
	body: unknown,
	headers: Headers,
): BodyInit | undefined {
	if (body === undefined) {
		return undefined
	}

	// A string is a ready-made body, except where the document says JSON:
	// there it is a JSON string value and must be encoded like any other.
	const passThrough = isPassThrough(body)
	const jsonString = kind === 'json' && typeof body === 'string'

	if (passThrough && !jsonString) {
		return body as BodyInit
	}

	if (kind === 'form-data') {
		return toFormData(body)
	}

	if (kind === 'urlencoded') {
		return toSearchParameters(body)
	}

	const hasContentType = headers.has('content-type')

	if (!hasContentType) {
		headers.set('content-type', 'application/json')
	}

	return JSON.stringify(body)
}

/** A content type read as text: none, JSON or `text/*`. */
function isTextual(type: string): boolean {
	if (type === '') {
		return true
	}

	const isJson = /json/i.test(type)

	if (isJson) {
		return true
	}

	return type.startsWith('text/')
}

/** A success body that does not parse is a broken contract and throws; an error body falls back to its text. */
async function readBody(response: Response): Promise<unknown> {
	const noContent = NO_CONTENT.has(response.status)

	if (noContent) {
		return undefined
	}

	const type = response.headers.get('content-type') ?? ''
	const textual = isTextual(type)

	if (textual) {
		const text = await response.text()

		if (text === '') {
			return undefined
		}

		const isJson = /json/i.test(type)

		if (!isJson) {
			return text
		}

		try {
			return JSON.parse(text)
		} catch (error) {
			if (response.ok) {
				throw error
			}

			return text
		}
	}

	return response.blob()
}

function pathText(path: readonly PropertyKey[]): string {
	let text = ''

	for (const segment of path) {
		if (typeof segment === 'number') {
			text += `[${segment}]`
		} else {
			text += text === '' ? String(segment) : `.${String(segment)}`
		}
	}

	return text === '' ? '(root)' : text
}

/** The issues of a zod error, structurally; anything else is its message. */
function issuesOf(error: unknown): string[] {
	const issues = (
		error as {
			issues?: unknown
		} | null
	)?.issues

	if (Array.isArray(issues)) {
		return issues.map((issue: { message?: unknown; path?: unknown }) => {
			const path = Array.isArray(issue?.path) ? issue.path : []

			return `${pathText(path)}: ${String(issue?.message ?? 'invalid')}`
		})
	}

	return [
		`(root): ${error instanceof Error ? error.message : String(error)}`,
	]
}

/**
 * Every key the payload has and the parsed value lacks, at any depth: what a
 * stripping validator dropped because the document does not declare it. For a
 * validator that is no zod schema, which cannot tell what it declares.
 */
function extraKeys(
	payload: unknown,
	parsed: unknown,
	path: PropertyKey[] = [],
): string[] {
	if (Array.isArray(payload) && Array.isArray(parsed)) {
		return payload.flatMap((item, index) =>
			extraKeys(item, parsed[index], [
				...path,
				index,
			]),
		)
	}

	if (!isRecord(payload) || !isRecord(parsed)) {
		return []
	}

	return Object.keys(payload).flatMap((key) => {
		const keyPath = [
			...path,
			key,
		]

		return Object.hasOwn(parsed, key)
			? extraKeys(payload[key], parsed[key], keyPath)
			: [
					pathText(keyPath),
				]
	})
}

/** What the check reads of a zod schema (`_zod.def`), structurally. */
type SchemaDefinition = {
	type?: string
	catchall?: unknown
	element?: unknown
	getter?: () => unknown
	in?: unknown
	innerType?: unknown
	items?: readonly unknown[]
	left?: unknown
	options?: readonly unknown[]
	rest?: unknown
	right?: unknown
	shape?: Record<string, unknown>
	valueType?: unknown
}

function definitionOf(schema: unknown): SchemaDefinition | undefined {
	return (
		schema as
			| {
					_zod?: {
						def?: SchemaDefinition
					}
			  }
			| null
			| undefined
	)?._zod?.def
}

function accepts(schema: unknown, payload: unknown): boolean {
	try {
		;(schema as Validator).parse(payload)

		return true
	} catch {
		return false
	}
}

type Path = PropertyKey[]

/**
 * The paths no schema declares: named by every list, itself or through a
 * parent — where one option does not know `buyer` and another knows it without
 * `buyer.secret`, only `buyer.secret` is extra.
 */
function undeclaredByAll(lists: Path[][]): Path[] {
	const isNamed = (path: Path, list: Path[]) =>
		list.some((named) => named.every((key, index) => key === path[index]))
	const found = new Map<string, Path>()

	for (const path of lists.flat()) {
		if (lists.every((list) => isNamed(path, list))) {
			found.set(JSON.stringify(path), path)
		}
	}

	return [
		...found.values(),
	]
}

/**
 * Every key of a payload the schema accepts that it does not declare, at any
 * depth. Read from the schema, not from its parsed copy: of a union
 * the copy keeps only what the first matching option declares, so a key the
 * document declares in another option would read as extra.
 */
function undeclaredKeys(
	schema: unknown,
	payload: unknown,
	path: Path = [],
): Path[] {
	const definition = definitionOf(schema)

	if (!definition || typeof payload !== 'object' || payload === null) {
		return []
	}

	if (definition.type === 'union') {
		return undeclaredByAll(
			(definition.options ?? [])
				.filter((option) => accepts(option, payload))
				.map((option) => undeclaredKeys(option, payload, path)),
		)
	}

	if (definition.type === 'intersection') {
		return undeclaredByAll([
			undeclaredKeys(definition.left, payload, path),
			undeclaredKeys(definition.right, payload, path),
		])
	}

	if (Array.isArray(payload)) {
		if (definition.type === 'array' || definition.type === 'tuple') {
			return payload.flatMap((item, index) =>
				undeclaredKeys(
					definition.element ?? definition.items?.[index] ?? definition.rest,
					item,
					[
						...path,
						index,
					],
				),
			)
		}
	} else if (definition.type === 'object' || definition.type === 'record') {
		return Object.entries(payload).flatMap(([key, value]) => {
			const keyPath = [
				...path,
				key,
			]
			const { shape } = definition
			const declared =
				shape && Object.hasOwn(shape, key)
					? shape[key]
					: (definition.valueType ?? definition.catchall)

			return declared === undefined
				? [
						keyPath,
					]
				: undeclaredKeys(declared, value, keyPath)
		})
	}

	// A wrapper (optional, nullable, default, lazy, pipe…) declares what it
	// wraps; anything else, such as `unknown`, declares whatever it accepts.
	return undeclaredKeys(
		definition.innerType ?? definition.in ?? definition.getter?.(),
		payload,
		path,
	)
}

/** A body's validator: its own status, then its range (`2XX`), then `default`. */
function validatorOf(
	validators: Record<string, Validator> | undefined,
	status: string,
): Validator | undefined {
	if (!validators) {
		return undefined
	}

	const range = Object.keys(validators).find(
		(code) => code.toUpperCase() === `${status[0]}XX`,
	)

	return (
		validators[status] ??
		(range === undefined ? undefined : validators[range]) ??
		validators.default
	)
}

/**
 * Checks a response body. A plain success check returns the parsed value and
 * lets its error through, as it always has; an error body, or any body in
 * strict mode, fails with `SdkValidationError`, and strict mode resolves the
 * body as sent so nothing the server returned is hidden.
 */
function checkResponse(
	operation: Operation,
	response: Response,
	validator: Validator,
	payload: unknown,
): unknown {
	const strict = operation.validate?.strict === true

	if (response.ok && !strict) {
		return validator.parse(payload)
	}

	let parsed: unknown

	try {
		parsed = validator.parse(payload)
	} catch (error) {
		throw new SdkValidationError(
			operation,
			response,
			payload,
			issuesOf(error),
			error,
		)
	}

	if (!strict) {
		return parsed
	}

	const extra = definitionOf(validator)
		? undeclaredKeys(validator, payload).map(pathText)
		: extraKeys(payload, parsed)

	if (extra.length > 0) {
		throw new SdkValidationError(
			operation,
			response,
			payload,
			extra.map((path) => `${path}: not declared by the document`),
		)
	}

	return payload
}

function mergeHeaders(target: Headers, source: unknown): void {
	if (source === undefined || source === null) {
		return
	}

	let isHeadersInit = source instanceof Headers

	if (!isHeadersInit) {
		isHeadersInit = Array.isArray(source)
	}

	if (isHeadersInit) {
		new Headers(source as HeadersInit).forEach((value, key) => {
			target.set(key, value)
		})
		return
	}

	const isSourceRecord = isRecord(source)

	if (isSourceRecord) {
		for (const [key, value] of Object.entries(source)) {
			if (value !== undefined && value !== null) {
				target.set(key, scalar(value))
			}
		}
	}
}

/**
 * Binds a config to the request pipeline. The generated tree calls the result
 * once per operation; it resolves whatever `returns` asks for.
 */
export function createCaller(config: ClientConfig<Returns>) {
	const send =
		config.fetch ??
		((...fetchArguments: Parameters<typeof fetch>) => fetch(...fetchArguments))
	const returns = config.returns ?? 'data'
	const baseURL = config.baseURL.replace(/\/+$/, '')

	return async function call(
		operation: Operation,
		input: Input = {},
		init: CallInit = {},
	): Promise<unknown> {
		const headers = new Headers()

		mergeHeaders(
			headers,
			typeof config.headers === 'function'
				? await config.headers()
				: config.headers,
		)
		mergeHeaders(headers, input.headers)
		mergeHeaders(headers, init.headers)

		if (operation.validate?.body && input.body !== undefined) {
			operation.validate.body.parse(input.body)
		}

		const url =
			baseURL +
			buildPath(operation, input.path) +
			buildQuery(input.query, operation.query)

		const request: RequestInit = {
			...init,
			headers,
			method: operation.method,
		}
		const body = encodeBody(operation.body, input.body, headers)

		if (body !== undefined) {
			request.body = body
		}

		if (config.credentials && !init.credentials) {
			request.credentials = config.credentials
		}

		const response = await send(url, request)
		const payload = await readBody(response)

		const status = String(response.status)
		const validator = validatorOf(
			response.ok ? operation.validate?.responses : operation.validate?.errors,
			status,
		)
		const value = validator
			? checkResponse(operation, response, validator, payload)
			: payload
		let declared = response.ok

		if (!declared) {
			const declaresStatus = operation.errors?.some((code) => {
				if (code === status || code === 'default') {
					return true
				}

				const upperCode = code.toUpperCase()

				return upperCode === `${status[0]}XX`
			})

			declared = declaresStatus === true
		}

		if (returns === 'result' && declared) {
			return response.ok
				? {
						data: value,
						ok: true,
						response,
						status: response.status,
					}
				: {
						error: value,
						ok: false,
						response,
						status: response.status,
					}
		}

		if (!response.ok) {
			throw new SdkError(operation, response, value)
		}

		return value
	}
}
