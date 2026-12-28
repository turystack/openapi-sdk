import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { defineSdk } from '@/config.js'
import { loadConfig } from '@/config-file.js'

let dir: string

beforeAll(async () => {
	dir = await mkdtemp(path.join(tmpdir(), 'openapi-sdk-config-'))
})

afterAll(async () => {
	await rm(dir, {
		force: true,
		recursive: true,
	})
})

describe('loadConfig', () => {
	it('finds openapi-sdk.config.ts and loads TypeScript without a build', async () => {
		const project = path.join(dir, 'ts')
		await mkdir(project)
		await writeFile(
			path.join(project, 'openapi-sdk.config.ts'),
			`const name: string = 'acme'\nexport default { input: './openapi.json', name, output: './sdk' }\n`,
		)

		const loaded = await loadConfig(project)

		expect(loaded.configs).toEqual([
			{
				input: './openapi.json',
				name: 'acme',
				output: './sdk',
			},
		])
		expect(loaded.workingDirectory).toBe(project)
		expect(loaded.file).toBe(path.join(project, 'openapi-sdk.config.ts'))
	})

	it('loads an explicit file exporting an array, resolving the working directory to its directory', async () => {
		await mkdir(path.join(dir, 'nested'))
		await writeFile(
			path.join(dir, 'nested/sdks.mjs'),
			`export default [{ name: 'a', input: 'a.json', output: 'a' }, { name: 'b', input: 'b.json', output: 'b' }]\n`,
		)

		const loaded = await loadConfig(dir, 'nested/sdks.mjs')

		expect(loaded.configs.map((config) => config.name)).toEqual([
			'a',
			'b',
		])
		expect(loaded.workingDirectory).toBe(path.join(dir, 'nested'))
	})

	it('refuses two SDKs writing to the same output', async () => {
		await writeFile(
			path.join(dir, 'twice.mjs'),
			`export default [{ name: 'a', input: 'a.json', output: './sdk' }, { name: 'b', input: 'b.json', output: 'sdk/' }]\n`,
		)

		await expect(loadConfig(dir, 'twice.mjs')).rejects.toThrow(
			'writes two SDKs to',
		)
	})

	it('explains a missing or malformed config', async () => {
		const empty = path.join(dir, 'empty')
		await mkdir(empty)
		await writeFile(path.join(dir, 'bad.mjs'), 'export default []\n')
		await writeFile(path.join(dir, 'null.mjs'), 'export default [null]\n')

		await expect(loadConfig(empty)).rejects.toThrow('No config file found')
		await expect(loadConfig(dir, 'nope.ts')).rejects.toThrow('does not exist')
		await expect(loadConfig(dir, 'bad.mjs')).rejects.toThrow(
			'must export default defineSdk',
		)
		await expect(loadConfig(dir, 'null.mjs')).rejects.toThrow(
			'must export default defineSdk',
		)
	})
})

describe('defineSdk', () => {
	it('returns its argument', () => {
		const config = {
			input: 'a.json',
			name: 'acme',
			output: 'sdk',
		}

		expect(defineSdk(config)).toBe(config)
	})
})
