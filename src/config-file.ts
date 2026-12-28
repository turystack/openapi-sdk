import { access } from 'node:fs/promises'
import path from 'node:path'

import { createJiti } from 'jiti'

import type { SdkConfig } from '@/config.js'

export const CONFIG_FILES = [
	'openapi-sdk.config.ts',
	'openapi-sdk.config.mts',
	'openapi-sdk.config.js',
	'openapi-sdk.config.mjs',
]

export type LoadedConfig = {
	configs: SdkConfig[]
	/** Directory of the config file: relative paths inside it resolve from here. */
	workingDirectory: string
	file: string
}

async function exists(file: string): Promise<boolean> {
	try {
		await access(file)
		return true
	} catch {
		return false
	}
}

/** Loads `file`, or the first `openapi-sdk.config.*` in `workingDirectory`; TypeScript needs no build step. */
export async function loadConfig(
	workingDirectory: string,
	file?: string,
): Promise<LoadedConfig> {
	let resolved: string | undefined

	if (file) {
		resolved = path.resolve(workingDirectory, file)

		const fileExists = await exists(resolved)

		if (!fileExists) {
			throw new Error(`Config file ${resolved} does not exist`)
		}
	} else {
		for (const name of CONFIG_FILES) {
			const candidateExists = await exists(path.join(workingDirectory, name))

			if (candidateExists) {
				resolved = path.join(workingDirectory, name)
				break
			}
		}
	}

	if (!resolved) {
		throw new Error(
			`No config file found in ${workingDirectory}; create ${CONFIG_FILES[0]} or pass --config`,
		)
	}

	const jiti = createJiti(import.meta.url, {
		moduleCache: false,
	})
	const loaded = await jiti.import<SdkConfig | SdkConfig[]>(resolved, {
		default: true,
	})
	const isList = Array.isArray(loaded)
	const configs = isList
		? loaded
		: [
				loaded,
			]
	let malformed = configs.length === 0

	if (!malformed) {
		malformed = configs.some(
			(config) => typeof config !== 'object' || config === null,
		)
	}

	if (malformed) {
		throw new Error(
			`${resolved} must export default defineSdk({ ... }) or an array of them`,
		)
	}

	const directory = path.dirname(resolved)
	const outputs = configs.map((config) =>
		typeof config.output === 'string'
			? path.resolve(directory, config.output)
			: '',
	)
	const shared = outputs.find((output, index) => {
		if (output === '') {
			return false
		}

		const firstIndex = outputs.indexOf(output)

		return firstIndex !== index
	})

	if (shared) {
		throw new Error(
			`${resolved} writes two SDKs to ${shared}; give each its own output`,
		)
	}

	return {
		configs,
		file: resolved,
		workingDirectory: directory,
	}
}
