import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { loadSpec } from '@/input.js'

let dir: string
let server: Server
let origin: string
let lastAuth: string | undefined

const SPEC = {
	info: {
		title: 'T',
		version: '1',
	},
	openapi: '3.0.3',
	paths: {},
}

beforeAll(async () => {
	dir = await mkdtemp(path.join(tmpdir(), 'openapi-sdk-input-'))
	server = createServer((request, response) => {
		lastAuth = request.headers.authorization
		if (request.url === '/openapi.json') {
			response.writeHead(200, {
				'content-type': 'application/json',
			})
			response.end(JSON.stringify(SPEC))
		} else {
			response.writeHead(404)
			response.end()
		}
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
	server.close()
	await rm(dir, {
		force: true,
		recursive: true,
	})
})

describe('loadSpec', () => {
	it('reads JSON and YAML files relative to the working directory', async () => {
		await writeFile(path.join(dir, 'a.json'), JSON.stringify(SPEC))
		await writeFile(
			path.join(dir, 'b.yaml'),
			'openapi: 3.0.3\ninfo:\n  title: Y\n  version: "1"\npaths: {}\n',
		)

		expect(
			await loadSpec('a.json', {
				workingDirectory: dir,
			}),
		).toEqual(SPEC)
		expect(
			await loadSpec('b.yaml', {
				workingDirectory: dir,
			}),
		).toMatchObject({
			info: {
				title: 'Y',
			},
		})
	})

	it('fetches a URL with the configured headers', async () => {
		expect(
			await loadSpec(`${origin}/openapi.json`, {
				headers: {
					authorization: 'Bearer x',
				},
				workingDirectory: dir,
			}),
		).toEqual(SPEC)
		expect(lastAuth).toBe('Bearer x')
		await loadSpec(`${origin}/openapi.json`, {
			workingDirectory: dir,
		})
		expect(lastAuth).toBeUndefined()
	})

	it('copies an object instead of sharing it', async () => {
		const loaded = await loadSpec(SPEC, {
			workingDirectory: dir,
		})

		expect(loaded).toEqual(SPEC)
		expect(loaded).not.toBe(SPEC)
	})

	it('says what went wrong', async () => {
		await writeFile(path.join(dir, 'bad.yaml'), 'a: [unclosed')
		await writeFile(path.join(dir, 'other.json'), '{"swaggerish": true}')

		await expect(
			loadSpec('missing.json', {
				workingDirectory: dir,
			}),
		).rejects.toThrow('Could not read')
		await expect(
			loadSpec('bad.yaml', {
				workingDirectory: dir,
			}),
		).rejects.toThrow('neither JSON nor YAML')
		await expect(
			loadSpec('other.json', {
				workingDirectory: dir,
			}),
		).rejects.toThrow('is not an OpenAPI document')
		await expect(
			loadSpec(
				{
					paths: {},
				},
				{
					workingDirectory: dir,
				},
			),
		).rejects.toThrow('The input object is not an OpenAPI document')
		await expect(
			loadSpec(`${origin}/nope`, {
				workingDirectory: dir,
			}),
		).rejects.toThrow('answered with status 404')
		await expect(
			loadSpec('http://127.0.0.1:1/openapi.json', {
				workingDirectory: dir,
			}),
		).rejects.toThrow('Could not reach')
	})
})
