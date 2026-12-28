import type { SdkOperation } from '@/model.js'
import { camelCase } from '@/naming.js'
import type { CollectedOperation } from '@/plugin.js'

import type { Operation } from '@/runtime/client.js'

export type RenderOperation = SdkOperation & CollectedOperation

export type RenderOptions = {
	banner: string
	name: string
	operations: RenderOperation[]
}

/** `acme` → `Acme`, `my-api` → `MyApi`. */
export function pascalName(name: string): string {
	const camel = camelCase(name)

	return camel.charAt(0).toUpperCase() + camel.slice(1)
}

export type IndexOptions = {
	/** Exports `SdkValidationError` too; on when `validate.errors` or `validate.strict` is. */
	validationError?: boolean
}

/** Every name `index.ts` exports besides the Kubb types it re-exports. */
export function indexNames(name: string, options: IndexOptions = {}): string[] {
	const pascal = pascalName(name)

	return [
		`create${pascal}`,
		pascal,
		`${pascal}Error`,
		`${pascal}ErrorBody`,
		`${pascal}Input`,
		`${pascal}Key`,
		`${pascal}Operations`,
		`${pascal}Output`,
		...(options.validationError
			? [
					`${pascal}ValidationError`,
				]
			: []),
		'CallInit',
		'ClientConfig',
		'Result',
		'Returns',
	]
}

function docComment(operation: RenderOperation, indent: string): string {
	const lines = [
		...(operation.summary
			? [
					operation.summary,
				]
			: []),
		...(operation.description && operation.description !== operation.summary
			? [
					'',
					...operation.description.split('\n'),
				]
			: []),
		...(operation.summary || operation.description
			? [
					'',
				]
			: []),
		`${operation.method} ${operation.path}`,
		...(operation.deprecated
			? [
					'@deprecated',
				]
			: []),
	].map((line) => line.replaceAll('*/', '*\\/'))

	return [
		`${indent}/**`,
		...lines.map((line) => (line ? `${indent} * ${line}` : `${indent} *`)),
		`${indent} */`,
	].join('\n')
}

function operationLiteral(operation: RenderOperation): string {
	const literal: Operation = {
		method: operation.method,
		path: operation.path,
		...(operation.body
			? {
					body: operation.body,
				}
			: {}),
		...(operation.query
			? {
					query: operation.query,
				}
			: {}),
		...(operation.errors
			? {
					errors: operation.errors,
				}
			: {}),
	}
	const json = JSON.stringify(literal)

	if (!operation.schemas) {
		return json
	}

	const validate: string[] = []

	if (operation.schemas.body) {
		validate.push(`body: schemas.${operation.schemas.body}`)
	}

	const byStatus = (
		entries: [
			string,
			string,
		][],
	) =>
		`{ ${entries
			.map(([status, schema]) => `${JSON.stringify(status)}: schemas.${schema}`)
			.join(', ')} }`
	const responses = Object.entries(operation.schemas.responses)

	if (responses.length > 0) {
		validate.push(`responses: ${byStatus(responses)}`)
	}

	const errors = Object.entries(operation.schemas.errors ?? {})

	if (errors.length > 0) {
		validate.push(`errors: ${byStatus(errors)}`)
	}

	if (operation.schemas.strict) {
		validate.push('strict: true')
	}

	return validate.length === 0
		? json
		: `${json.slice(0, -1)}, validate: { ${validate.join(', ')} } }`
}

function member(operation: RenderOperation, indent: string): string {
	return [
		docComment(operation, indent),
		`${indent}${operation.name}: op<${JSON.stringify(operation.key)}>(${operationLiteral(operation)}),`,
	].join('\n')
}

export function renderSdk(options: RenderOptions): string {
	const pascal = pascalName(options.name)
	const operations = [
		...options.operations,
	].sort((a, b) => a.key.localeCompare(b.key))
	const usesSchemas = operations.some((operation) => operation.schemas)
	const root = operations.filter((operation) => !operation.namespace)
	const namespaces = new Map<string, RenderOperation[]>()

	for (const operation of operations) {
		if (operation.namespace) {
			namespaces.set(operation.namespace, [
				...(namespaces.get(operation.namespace) ?? []),
				operation,
			])
		}
	}

	const tree = [
		...root.map((operation) => member(operation, '\t\t')),
		...[
			...namespaces.entries(),
		].map(([namespace, members]) =>
			[
				`\t\t${namespace}: {`,
				...members.map((operation) => member(operation, '\t\t\t')),
				'\t\t},',
			].join('\n'),
		),
	]

	return `${options.banner}
import {
	type OperationArguments,
	type ClientConfig,
	createCaller,
	type ErrorBody,
	type Operation,
	type Output,
	type Returns,
	type SuccessBody,
} from './client.js'
${usesSchemas ? "import * as schemas from './schemas.js'\n" : ''}import type * as types from './types.js'

/** Every operation by its dot path, with the Kubb types behind it. */
export type ${pascal}Operations = {
${operations
	.map(
		(operation) =>
			`\t${JSON.stringify(operation.key)}: {\n\t\tinput: types.${operation.optionsType}\n\t\tresponses: types.${operation.responsesType}\n\t}`,
	)
	.join('\n')}
}

export type ${pascal}Key = keyof ${pascal}Operations

/** What an operation accepts: \`{ body, path, query, headers }\`. */
export type ${pascal}Input<K extends ${pascal}Key> = ${pascal}Operations[K]['input']

/** The body of a success (2xx) response. */
export type ${pascal}Output<K extends ${pascal}Key> = SuccessBody<
	${pascal}Operations[K]['responses']
>

/** The bodies the document declares for every other status. */
export type ${pascal}ErrorBody<K extends ${pascal}Key> = ErrorBody<
	${pascal}Operations[K]['responses']
>

export function create${pascal}<R extends Returns = 'data'>(
	config: ClientConfig<R>,
) {
	const call = createCaller(config)
	const op =
		<K extends ${pascal}Key>(operation: Operation) =>
		(...[input, init]: OperationArguments<${pascal}Input<K>>) =>
			call(operation, input, init) as Promise<
				Output<${pascal}Operations[K]['responses'], R>
			>

	return {
${tree.join('\n')}
	}
}

export type ${pascal}<R extends Returns = 'data'> = ReturnType<
	typeof create${pascal}<R>
>
`
}

export function renderIndex(
	name: string,
	banner: string,
	options: IndexOptions = {},
): string {
	const pascal = pascalName(name)
	const validationError = options.validationError
		? `export { SdkValidationError as ${pascal}ValidationError } from './client.js'\n`
		: ''

	return `${banner}
export type {
	CallInit,
	ClientConfig,
	Result,
	Returns,
} from './client.js'
export { SdkError as ${pascal}Error } from './client.js'
${validationError}export {
	type ${pascal},
	type ${pascal}ErrorBody,
	type ${pascal}Input,
	type ${pascal}Key,
	type ${pascal}Operations,
	type ${pascal}Output,
	create${pascal},
} from './sdk.js'
export type * from './types.js'
`
}
