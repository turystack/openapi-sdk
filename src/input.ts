import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { parse as parseYaml } from 'yaml'

export type SpecInput = string | Record<string, unknown>

export type LoadOptions = {
	/** Relative file inputs resolve against it. */
	workingDirectory: string
	/** Sent when `input` is a URL, e.g. to reach a protected document. */
	headers?: Record<string, string>
}

function isRecord(value: unknown): value is Record<string, unknown> {
	if (typeof value !== 'object' || value === null) {
		return false
	}

	const isArray = Array.isArray(value)

	return !isArray
}

function parseDocument(text: string, source: string): Record<string, unknown> {
	let value: unknown

	try {
		value = JSON.parse(text)
	} catch {
		try {
			value = parseYaml(text)
		} catch (error) {
			throw new Error(
				`${source} is neither JSON nor YAML: ${(error as Error).message}`,
			)
		}
	}

	return assertOpenApi(value, source)
}

function assertOpenApi(
	value: unknown,
	source: string,
): Record<string, unknown> {
	const isDocument = isRecord(value)

	if (!isDocument || !('openapi' in value || 'swagger' in value)) {
		throw new Error(
			`${source} is not an OpenAPI document: it has no "openapi" or "swagger" field`,
		)
	}

	return value
}

/** Reads the document from a file path, a URL, or an object already in memory. */
export async function loadSpec(
	input: SpecInput,
	options: LoadOptions,
): Promise<Record<string, unknown>> {
	if (typeof input !== 'string') {
		return assertOpenApi(structuredClone(input), 'The input object')
	}

	const isUrl = /^https?:\/\//i.test(input)

	if (isUrl) {
		let response: Response

		try {
			response = await fetch(input, {
				headers: options.headers ?? {},
			})
		} catch (error) {
			throw new Error(`Could not reach ${input}: ${(error as Error).message}`)
		}

		if (!response.ok) {
			throw new Error(`${input} answered with status ${response.status}`)
		}

		return parseDocument(await response.text(), input)
	}

	const file = path.resolve(options.workingDirectory, input)
	let text: string

	try {
		text = await readFile(file, 'utf8')
	} catch (error) {
		throw new Error(`Could not read ${file}: ${(error as Error).message}`)
	}

	return parseDocument(text, file)
}
