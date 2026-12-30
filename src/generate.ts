import { randomUUID } from 'node:crypto'
import {
	mkdir,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	writeFile,
} from 'node:fs/promises'
import path from 'node:path'

import { adapterOas } from '@kubb/adapter-oas'
import { pluginTs } from '@kubb/plugin-ts'
import { pluginZod } from '@kubb/plugin-zod'
import { createKubb } from 'kubb'

import type { SdkConfig } from '@/config.js'
import { loadSpec } from '@/input.js'
import { buildModel } from '@/model.js'
import { camelCase, isValidName } from '@/naming.js'
import { createCollector, type OperationTypeName } from '@/plugin.js'
import {
	indexNames,
	type RenderOperation,
	renderIndex,
	renderSdk,
} from '@/render.js'

/** Names the SDK a directory holds; without it a run refuses to replace the directory. */
export const MARKER = '.openapi-sdk'

export type GenerateOptions = {
	/** Relative `input` and `output` resolve against it. Defaults to `process.cwd()`. */
	workingDirectory?: string
}

export type GenerateResult = {
	files: string[]
	operations: number
	output: string
}

const RUNTIME = new URL('./runtime/client.ts', import.meta.url)

function exportedNames(source: string): string[] {
	return [
		...source.matchAll(
			/^export\s+(?:declare\s+)?(?:type|const|interface|enum|function|class)\s+([A-Za-z_$][\w$]*)/gm,
		),
	].map((match) => match[1]!)
}

/** Names of an operation's types that a schema of the document takes for something else. */
function shadowedNames(
	document: Record<string, unknown>,
	typeNames: OperationTypeName[],
): string[] {
	const { schemas } = (document.components ?? {}) as {
		schemas?: object
	}
	const declared = new Set(Object.keys(schemas ?? {}))

	return [
		...new Set(
			typeNames
				.filter(({ name, refersTo }) => declared.has(name) && refersTo !== name)
				.map(({ name }) => name),
		),
	]
}

function duplicates(names: string[]): string[] {
	return [
		...new Set(names.filter((name, index) => names.indexOf(name) !== index)),
	]
}

/**
 * Corrects two places where plugin-zod 5.4 disagrees with plugin-ts or zod 4:
 *
 * - A binary field is typed `Blob` but checked with `instanceof File`, so a
 *   Blob that compiles fails validation. File extends Blob, so checking Blob
 *   accepts both and matches the type.
 * - An object whose fields have defaults gets `.default({})`. zod 4 skips
 *   parsing a default, so `{}` must already be the output type and does not
 *   compile. `.prefault({})` parses it and fills the inner defaults, which is
 *   what the document means.
 */
export function patchSchemas(source: string): string {
	// Anchored to code context: a call or a schema name closes before it and
	// code continues after it. The same text inside a string or a regex from the document
	// (a pattern, an example, a default) is followed by a quote or a slash.
	return source
		.replace(/\bz\.instanceof\(File\)(?=[\s.,)\]}])/g, 'z.instanceof(Blob)')
		.replace(/(?<=[\w$)])\.default\(\{\}\)(?=[\s.,)\]}])/g, '.prefault({})')
}

/** Drops the `.js` of the imports between the generated files, and of nothing else. */
export function dropImportExtensions(source: string): string {
	return source.replace(
		/^((?:import|export|\}).*? from (['"])\.\/[\w-]+)\.js(\2;?)$/gm,
		'$1$3',
	)
}

/**
 * Refuses a directory that holds anything but this SDK: the project itself, a
 * parent of it, foreign files, or another SDK. Nothing is deleted here.
 */
async function checkOutput(
	output: string,
	workingDirectory: string,
	name: string,
): Promise<boolean> {
	const relative = path.relative(output, workingDirectory)
	let holdsProject = relative === ''

	if (!holdsProject && relative !== '..') {
		const isAncestorPath = relative.startsWith(`..${path.sep}`)

		holdsProject = !isAncestorPath
	}

	if (holdsProject) {
		throw new Error(
			`output ${output} is the project directory or one of its parents; point it at a dedicated directory`,
		)
	}

	let entries: string[]

	try {
		entries = await readdir(output)
	} catch {
		return false
	}

	if (entries.length === 0) {
		return true
	}

	const hasMarker = entries.includes(MARKER)

	if (!hasMarker) {
		throw new Error(
			`output ${output} has files openapi-sdk did not write; point it at an empty or new directory`,
		)
	}

	let owner: unknown

	try {
		owner = JSON.parse(await readFile(path.join(output, MARKER), 'utf8')).name
	} catch {
		owner = undefined
	}

	if (owner !== name) {
		throw new Error(
			`output ${output} holds the SDK "${String(owner)}"; give "${name}" its own directory`,
		)
	}

	return true
}

/** Puts the finished SDK in place; the previous one stays until the new one is complete. */
async function swapIn(staging: string, output: string, exists: boolean) {
	if (!exists) {
		await rename(staging, output)
		return
	}

	const previous = `${staging}-previous`

	await rename(output, previous)
	await rename(staging, output)
	await rm(previous, {
		force: true,
		recursive: true,
	})
}

function validateFlags(validate: SdkConfig['validate']) {
	if (typeof validate === 'object' && validate !== null) {
		const strict = validate.strict === true
		const response =
			validate.response === true || (strict && validate.response === undefined)

		return {
			errors: validate.errors === true,
			request: validate.request === true,
			response,
			strict,
		}
	}

	return {
		errors: false,
		request: validate === true || validate === 'request',
		response: validate === true || validate === 'response',
		strict: false,
	}
}

export async function generate(
	config: SdkConfig,
	options: GenerateOptions = {},
): Promise<GenerateResult> {
	const workingDirectory = path.resolve(
		options.workingDirectory ?? process.cwd(),
	)

	const factoryName = camelCase(config.name ?? '')
	const validFactoryName = isValidName(factoryName)

	if (!validFactoryName) {
		throw new Error(
			`name "${config.name}" cannot name a factory; use letters and digits, starting with a letter`,
		)
	}

	if (typeof config.output !== 'string' || config.output === '') {
		throw new Error('output is required: the directory the SDK is written to')
	}

	const output = path.resolve(workingDirectory, config.output)
	const document = await loadSpec(config.input, {
		workingDirectory,
		...(config.headers
			? {
					headers: config.headers,
				}
			: {}),
	})
	const model = buildModel(document, config.naming)
	const flags = validateFlags(config.validate)
	const withSchemas = flags.request || flags.response || flags.errors
	const info = (document.info ?? {}) as {
		title?: unknown
		version?: unknown
	}
	const source = [
		info.title,
		info.version,
	]
		.filter((part) => typeof part === 'string')
		.join(' ')
	const banner = `// Generated by @turystack/openapi-sdk${source ? ` from ${source}` : ''}. Do not edit.\n`

	// A symlinked output is replaced where it points, so the link survives.
	const target = await realpath(output).catch(() => output)
	const exists = await checkOutput(target, workingDirectory, config.name)
	// Built beside the output and swapped in at the end, so a run that fails
	// anywhere leaves the previous SDK exactly as it was.
	const staging = path.join(
		path.dirname(target),
		`.${path.basename(target)}.openapi-sdk-${randomUUID()}`,
	)

	await mkdir(staging, {
		recursive: true,
	})

	try {
		const result = await build(staging)

		await swapIn(staging, target, exists)

		return {
			...result,
			output,
		}
	} catch (error) {
		await rm(staging, {
			force: true,
			recursive: true,
		})
		throw error
	}

	async function build(output: string) {
		const collector = createCollector(withSchemas)
		const kubb = createKubb({
			adapter: adapterOas({
				// `date-time` as an ISO string that may carry an offset: the
				// default `z.iso.datetime()` refuses `2026-11-08T10:00:00-03:00`.
				dateType: 'stringOffset',
				validate: false,
			}),
			input: model.spec,
			output: {
				clean: false,
				defaultBanner: false,
				format: false,
				lint: false,
				path: output,
			},
			plugins: [
				pluginTs({
					output: {
						banner,
						mode: 'file',
						path: 'types.ts',
					},
				}),
				...(withSchemas
					? [
							pluginZod({
								output: {
									banner,
									mode: 'file',
									path: 'schemas.ts',
								},
							}),
						]
					: []),
				collector.plugin,
			],
			root: workingDirectory,
		})
		const build = await kubb.safeBuild()
		const errors = build.diagnostics.filter(
			(diagnostic) =>
				'severity' in diagnostic && diagnostic.severity === 'error',
		)

		if (errors.length > 0) {
			throw new Error(
				`Kubb could not generate the types:\n${errors.map((error) => `  - ${'message' in error ? error.message : JSON.stringify(error)}`).join('\n')}`,
			)
		}

		const typesSource =
			model.operations.length > 0
				? await readFile(path.join(output, 'types.ts'), 'utf8')
				: ''
		const typeNames = exportedNames(typesSource)
		let schemaNames: string[] = []

		if (withSchemas && model.operations.length > 0) {
			const schemasFile = path.join(output, 'schemas.ts')
			const schemasSource = patchSchemas(await readFile(schemasFile, 'utf8'))

			await writeFile(schemasFile, schemasSource)
			schemaNames = exportedNames(schemasSource)
		}
		const problems = [
			...duplicates(typeNames).map(
				(name) =>
					`types.ts declares ${name} twice; a schema name collides with an operation's type names`,
			),
			...shadowedNames(document, collector.typeNames).map(
				(name) =>
					`the document declares a schema named ${name}, the name of an operation's type; the SDK would type the operation with the schema, so rename one of them`,
			),
			...duplicates(schemaNames).map(
				(name) => `schemas.ts declares ${name} twice`,
			),
			...indexNames(config.name, {
				validationError: flags.errors || flags.strict,
			})
				.filter((name) => typeNames.includes(name))
				.map(
					(name) =>
						`the document declares a schema named ${name}, which the SDK also exports; rename the SDK with a different name`,
				),
		]

		const typeSet = new Set(typeNames)
		const schemaSet = new Set(schemaNames)
		const operations: RenderOperation[] = []

		for (const operation of model.operations) {
			const collected = collector.collected.get(operation.id)

			if (!collected) {
				problems.push(
					`Kubb did not report ${operation.method} ${operation.path}`,
				)
				continue
			}

			for (const name of [
				collected.optionsType,
				collected.responsesType,
			]) {
				const typeGenerated = typeSet.has(name)

				if (!typeGenerated) {
					problems.push(
						`types.ts has no ${name} for ${operation.method} ${operation.path}`,
					)
				}
			}

			const bodySchema = collected.schemas?.body
			let validatedBodySchema: string | undefined

			if (flags.request && bodySchema) {
				const bodySchemaGenerated = schemaSet.has(bodySchema)

				if (bodySchemaGenerated) {
					validatedBodySchema = bodySchema
				}
			}

			const generatedSchemas = collected.schemas
				? Object.entries(collected.schemas.responses).filter(([, name]) =>
						schemaSet.has(name),
					)
				: []
			const successSchemas = generatedSchemas.filter(([status]) =>
				status.startsWith('2'),
			)
			// A success is a 2xx by its own status, or `default` when the
			// document declares no 2xx at all; every other declared status,
			// `default` included, is an error body.
			const successResponses = flags.response
				? Object.fromEntries(
						successSchemas.length > 0
							? successSchemas
							: generatedSchemas.filter(([status]) => status === 'default'),
					)
				: {}
			const errorResponses = flags.errors
				? Object.fromEntries(
						generatedSchemas.filter(([status]) => !status.startsWith('2')),
					)
				: {}
			const validatesErrors = Object.keys(errorResponses).length > 0
			const validatesResponses =
				Object.keys(successResponses).length > 0 || validatesErrors
			const schemas = collected.schemas
				? {
						...(validatedBodySchema
							? {
									body: validatedBodySchema,
								}
							: {}),
						responses: successResponses,
						...(validatesErrors
							? {
									errors: errorResponses,
								}
							: {}),
						...(flags.strict && validatesResponses
							? {
									strict: true,
								}
							: {}),
					}
				: undefined
			const { schemas: _, ...rest } = collected
			const keepsSchemas =
				schemas !== undefined &&
				(schemas.body !== undefined || validatesResponses)

			operations.push({
				...operation,
				...rest,
				...(keepsSchemas && schemas
					? {
							schemas,
						}
					: {}),
			})
		}

		if (problems.length > 0) {
			throw new Error(
				`The generated SDK would not compile:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`,
			)
		}

		const files: Record<string, string> = {
			'client.ts': `${banner}${await readFile(RUNTIME, 'utf8')}`,
			'index.ts': renderIndex(config.name, banner, {
				validationError: flags.errors || flags.strict,
			}),
			'sdk.ts': renderSdk({
				banner,
				name: config.name,
				operations,
			}),
			...(model.operations.length === 0
				? {
						'types.ts': `${banner}export {}\n`,
					}
				: {}),
			[MARKER]: `${JSON.stringify(
				{
					generator: '@turystack/openapi-sdk',
					name: config.name,
				},
				null,
				2,
			)}\n`,
		}

		await Promise.all(
			Object.entries(files).map(([file, content]) =>
				writeFile(path.join(output, file), content),
			),
		)

		const written = (await readdir(output))
			.filter((file) => file !== MARKER)
			.sort()

		if (config.importExtension === 'none') {
			await Promise.all(
				written.map(async (file) => {
					const target = path.join(output, file)

					await writeFile(
						target,
						dropImportExtensions(await readFile(target, 'utf8')),
					)
				}),
			)
		}

		return {
			files: written,
			operations: operations.length,
		}
	}
}
