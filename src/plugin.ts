import { defineGenerator, definePlugin } from '@kubb/core'
import type { PluginTs } from '@kubb/plugin-ts'
import type { PluginZod } from '@kubb/plugin-zod'

import type { BodyKind, ParameterStyle } from '@/runtime/client.js'

/** What the SDK needs from Kubb about one operation, keyed by its operationId. */
export type CollectedOperation = {
	body?: BodyKind
	/** Declared non-2xx statuses, `default` included. */
	errors?: string[]
	optionsType: string
	query?: Record<string, ParameterStyle>
	responsesType: string
	/** zod export names; only present when validation is on. */
	schemas?: {
		body?: string
		/** By status; the collector records every declared one here. */
		responses: Record<string, string>
		/** Non-2xx bodies to check, set by `generate` when `validate.errors` is on. */
		errors?: Record<string, string>
		/** Set by `generate` when `validate.strict` is on. */
		strict?: boolean
	}
}

/** A type Kubb writes for an operation, and the schema of the document it prints. */
export type OperationTypeName = {
	name: string
	/** The declared component behind it, when the type only renames one. */
	refersTo?: string
}

const QUERY_STYLES = new Set([
	'form',
	'spaceDelimited',
	'pipeDelimited',
	'deepObject',
])

/** JSON wins when an operation accepts several media types. */
export function bodyKind(contentTypes: string[]): BodyKind | undefined {
	if (contentTypes.length === 0) {
		return undefined
	}

	const types = contentTypes.map((type) => type.toLowerCase())

	const acceptsJson = types.some((type) => {
		if (type === 'application/json') {
			return true
		}

		return /\+json$|\/json/.test(type)
	})

	if (acceptsJson) {
		return 'json'
	}

	const acceptsFormData = types.includes('multipart/form-data')

	if (acceptsFormData) {
		return 'form-data'
	}

	const acceptsUrlencoded = types.includes('application/x-www-form-urlencoded')

	if (acceptsUrlencoded) {
		return 'urlencoded'
	}

	return 'raw'
}

/** The component a schema node points at, when it is a reference and nothing more. */
function componentOf(schema: unknown): string | undefined {
	const { ref, type } = (schema ?? {}) as {
		ref?: string
		type?: string
	}

	return type === 'ref' ? ref?.split('/').at(-1) : undefined
}

/**
 * A Kubb plugin that writes nothing: it walks the operations after `plugin-ts`
 * (and `plugin-zod`) and records the names they gave each one, so the SDK
 * imports exactly what Kubb printed instead of guessing its naming rules.
 */
export function createCollector(withSchemas: boolean) {
	const collected = new Map<string, CollectedOperation>()
	const typeNames: OperationTypeName[] = []

	const generator = defineGenerator({
		name: 'openapi-sdk-collector',
		operations(nodes, context) {
			const typesResolver = context.getResolver(
				'plugin-ts',
			) as PluginTs['resolver']
			const zodResolver = withSchemas
				? (context.getResolver('plugin-zod') as PluginZod['resolver'])
				: undefined

			for (const node of nodes) {
				typeNames.push(
					...[
						typesResolver.response.options(node),
						typesResolver.response.response(node),
						typesResolver.response.responses(node),
					].map((name) => ({
						name,
					})),
					...node.responses.map((response) => ({
						name: typesResolver.response.status(node, response.statusCode),
						refersTo: componentOf(response.content?.[0]?.schema),
					})),
					...(node.requestBody
						? [
								{
									name: typesResolver.response.body(node),
									refersTo: componentOf(node.requestBody.content?.[0]?.schema),
								},
							]
						: []),
				)

				const contentTypes =
					node.requestBody?.content?.map((content) => content.contentType) ?? []
				const body = bodyKind(contentTypes)
				const query: Record<string, ParameterStyle> = {}

				for (const parameter of node.parameters) {
					if (parameter.in !== 'query') {
						continue
					}

					let style: NonNullable<ParameterStyle['style']> = 'form'

					if (parameter.style) {
						const knownStyle = QUERY_STYLES.has(parameter.style)

						if (knownStyle) {
							style = parameter.style as NonNullable<ParameterStyle['style']>
						}
					}

					const explode = parameter.explode ?? style === 'form'

					if (style !== 'form' || !explode) {
						query[parameter.name] = {
							explode,
							style,
						}
					}
				}

				const errors = node.responses
					.map((response) => String(response.statusCode))
					.filter((status) => !status.startsWith('2'))
				const queryStyleCount = Object.keys(query).length

				collected.set(node.operationId, {
					...(errors.length > 0
						? {
								errors,
							}
						: {}),
					optionsType: typesResolver.response.options(node),
					responsesType: typesResolver.response.responses(node),
					...(body
						? {
								body,
							}
						: {}),
					...(queryStyleCount > 0
						? {
								query,
							}
						: {}),
					...(zodResolver
						? {
								schemas: {
									...(body
										? {
												body: zodResolver.response.body(node),
											}
										: {}),
									responses: Object.fromEntries(
										node.responses.map((response) => [
											String(response.statusCode),
											zodResolver.response.status(node, response.statusCode),
										]),
									),
								},
							}
						: {}),
				})
			}

			return []
		},
	})

	const plugin = definePlugin(() => ({
		dependencies: withSchemas
			? [
					'plugin-ts',
					'plugin-zod',
				]
			: [
					'plugin-ts',
				],
		hooks: {
			'kubb:plugin:setup'(context) {
				context.addGenerator(generator)
			},
		},
		name: 'plugin-openapi-sdk',
	}))

	return {
		collected,
		plugin: plugin(),
		typeNames,
	}
}
