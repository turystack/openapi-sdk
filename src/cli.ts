#!/usr/bin/env node
import path from 'node:path'
import { parseArgs } from 'node:util'

import { loadConfig } from '@/config-file.js'
import { generate } from '@/generate.js'

const USAGE = `Usage: openapi-sdk generate [--config <file>]

Writes every SDK declared in openapi-sdk.config.ts (or the file given).`

async function main(): Promise<void> {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: {
			config: {
				short: 'c',
				type: 'string',
			},
			help: {
				short: 'h',
				type: 'boolean',
			},
		},
	})

	if (values.help) {
		console.log(USAGE)
		return
	}

	if (positionals[0] !== 'generate') {
		console.error(USAGE)
		process.exitCode = 1
		return
	}

	const { configs, workingDirectory } = await loadConfig(
		process.cwd(),
		values.config,
	)

	for (const config of configs) {
		const result = await generate(config, {
			workingDirectory,
		})
		const relativeOutput = path.relative(process.cwd(), result.output)

		console.log(
			`✓ ${config.name}: ${result.operations} operations → ${relativeOutput || '.'}`,
		)
	}
}

main().catch((error: unknown) => {
	console.error(`✗ ${error instanceof Error ? error.message : String(error)}`)
	process.exitCode = 1
})
