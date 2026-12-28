import { describe, expect, it } from 'vitest'

import { bodyKind } from '@/plugin.js'

describe('bodyKind', () => {
	it.each([
		[
			[],
			undefined,
		],
		[
			[
				'application/json',
			],
			'json',
		],
		[
			[
				'application/merge-patch+json',
			],
			'json',
		],
		[
			[
				'multipart/form-data',
				'application/json',
			],
			'json',
		],
		[
			[
				'multipart/form-data',
			],
			'form-data',
		],
		[
			[
				'application/x-www-form-urlencoded',
			],
			'urlencoded',
		],
		[
			[
				'application/octet-stream',
			],
			'raw',
		],
		[
			[
				'Application/JSON',
			],
			'json',
		],
	])('%j → %s', (types, expected) => {
		expect(bodyKind(types)).toBe(expected)
	})
})
