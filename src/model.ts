import {
	defaultMethod,
	defaultNamespace,
	isValidName,
	type Naming,
	type NamingOperation,
} from '@/naming.js'

const HTTP_METHODS = [
	'get',
	'put',
	'post',
	'delete',
	'options',
	'head',
	'patch',
	'trace',
] as const

export type SdkOperation = {
	deprecated: boolean
	description?: string
	/** Unique operationId handed to Kubb; the generated type names derive from it. */
	id: string
	/** `coupon.create`, or `health` for an untagged operation. */
	key: string
	method: string
	name: string
	namespace?: string
	path: string
	summary?: string
}

export type SdkModel = {
	operations: SdkOperation[]
	/** The input document with every operationId replaced by `SdkOperation.id`. */
	spec: Record<string, unknown>
}

/** Raised when the document cannot become an SDK; lists every problem at once. */
export class SdkModelError extends Error {
	readonly problems: string[]

	constructor(problems: string[]) {
		super(
			`The OpenAPI document cannot become an SDK:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`,
		)
		this.name = 'SdkModelError'
		this.problems = problems
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	if (typeof value !== 'object' || value === null) {
		return false
	}

	const isArray = Array.isArray(value)

	return !isArray
}

/** Static segments every path starts with, keeping at least one segment per path. */
function sharedPrefix(paths: string[]): string[] {
	const split = paths.map((path) => path.split('/').filter(Boolean))

	if (split.length === 0) {
		return []
	}

	const limit = Math.min(...split.map((segments) => segments.length)) - 1
	const prefix: string[] = []

	for (let index = 0; index < limit; index++) {
		const segment = split[0]![index]!

		const isParameter = segment.startsWith('{')

		if (isParameter) {
			break
		}

		const differs = split.some((segments) => segments[index] !== segment)

		if (differs) {
			break
		}

		prefix.push(segment)
	}

	return prefix
}

function describe(operation: NamingOperation): string {
	return `${operation.method.toUpperCase()} ${operation.path}`
}

export function buildModel(
	document: Record<string, unknown>,
	naming: Naming = {},
): SdkModel {
	const spec = structuredClone(document)
	const documentPaths = spec.paths
	const hasPaths = isRecord(documentPaths)
	const paths = hasPaths ? documentPaths : {}
	const prefix = sharedPrefix(Object.keys(paths))
	const problems: string[] = []
	const operations: SdkOperation[] = []
	const owners = new Map<string, NamingOperation>()
	const usedIds = new Set<string>()

	for (const [path, item] of Object.entries(paths)) {
		const isPathItem = isRecord(item)

		if (!isPathItem) {
			continue
		}

		if ('$ref' in item) {
			problems.push(
				`${path}: path items behind a $ref are not supported; bundle the document first`,
			)
			continue
		}

		const relativePath = `/${path
			.split('/')
			.filter(Boolean)
			.slice(prefix.length)
			.join('/')}`

		for (const method of HTTP_METHODS) {
			const raw = item[method]

			const isOperationObject = isRecord(raw)

			if (!isOperationObject) {
				continue
			}

			const rawTags = raw.tags
			const hasTagList = Array.isArray(rawTags)
			const tags = hasTagList
				? rawTags.filter((tag): tag is string => typeof tag === 'string')
				: []
			const operation: NamingOperation = {
				method,
				path,
				...(typeof raw.operationId === 'string' && raw.operationId !== ''
					? {
							operationId: raw.operationId,
						}
					: {}),
				...(tags[0]
					? {
							tag: tags[0],
						}
					: {}),
			}

			const fallbackName = defaultMethod(operation, relativePath)
			const name = naming.method
				? naming.method(operation, fallbackName)
				: fallbackName
			const namespace =
				operation.tag === undefined
					? undefined
					: naming.namespace
						? naming.namespace(operation.tag, defaultNamespace(operation.tag))
						: defaultNamespace(operation.tag)

			const validName = isValidName(name)

			if (!validName) {
				problems.push(
					`${describe(operation)}: "${name}" is not a valid method name; rename it with naming.method`,
				)
				continue
			}

			if (namespace !== undefined) {
				const validNamespace = isValidName(namespace)

				if (!validNamespace) {
					problems.push(
						`${describe(operation)}: tag "${operation.tag}" becomes "${namespace}", which is not a valid name; rename it with naming.namespace`,
					)
					continue
				}
			}

			const key = namespace === undefined ? name : `${namespace}.${name}`
			const owner = owners.get(key)

			if (owner) {
				problems.push(
					`${describe(owner)} and ${describe(operation)} both become "${key}"; rename one with naming.method or a distinct operationId`,
				)
				continue
			}

			owners.set(key, operation)

			// Kubb names types by PascalCase(operationId), so uniqueness is checked
			// on the letters alone: `couponCodes_redeem` and `coupon_codesRedeem`
			// would both print `CouponCodesRedeem`.
			const base = namespace === undefined ? name : `${namespace}_${name}`
			let id = base

			for (
				let suffix = 2;
				usedIds.has(id.replace(/[^A-Za-z0-9]/g, '').toLowerCase());
				suffix++
			) {
				id = `${base}${suffix}`
			}

			usedIds.add(id.replace(/[^A-Za-z0-9]/g, '').toLowerCase())
			raw.operationId = id

			operations.push({
				deprecated: raw.deprecated === true,
				id,
				key,
				method: method.toUpperCase(),
				name,
				path,
				...(namespace === undefined
					? {}
					: {
							namespace,
						}),
				...(typeof raw.summary === 'string'
					? {
							summary: raw.summary,
						}
					: {}),
				...(typeof raw.description === 'string'
					? {
							description: raw.description,
						}
					: {}),
			})
		}
	}

	const namespaces = new Set(
		operations.flatMap((operation) =>
			operation.namespace === undefined
				? []
				: [
						operation.namespace,
					],
		),
	)

	for (const operation of operations) {
		if (operation.namespace !== undefined) {
			continue
		}

		const collidesWithTag = namespaces.has(operation.name)

		if (collidesWithTag) {
			problems.push(
				`untagged ${operation.method} ${operation.path} becomes "${operation.name}", which is also the name of a tag; rename it with naming.method`,
			)
		}
	}

	if (problems.length > 0) {
		throw new SdkModelError(problems)
	}

	return {
		operations,
		spec,
	}
}
