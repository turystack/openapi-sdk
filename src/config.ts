import type { SpecInput } from '@/input.js'
import type { Naming } from '@/naming.js'

export type SdkConfig = {
	/** Names the factory and the types: `acme` → `createAcme`, `AcmeError`, `AcmeInput`. */
	name: string
	/** A file path, an http(s) URL, or the parsed document. */
	input: SpecInput
	/** Directory the SDK is written to. Must be empty, new, or a previous output. */
	output: string
	/** Headers sent when `input` is a URL. */
	headers?: Record<string, string>
	naming?: Naming
	/**
	 * How the generated files import each other: `js` (the default) writes
	 * `./client.js`, which NodeNext needs; `none` writes `./client`, for a
	 * bundler that does not take `.js` for a `.ts` file, such as Next's Turbopack.
	 */
	importExtension?: ImportExtension
	/**
	 * Validate with zod at runtime: `request` checks bodies before sending,
	 * `response` checks what comes back, `true` does both. The object form adds
	 * error bodies and strict checking; see {@link ValidateOptions}. Needs `zod`
	 * installed.
	 */
	validate?: boolean | 'request' | 'response' | ValidateOptions
}

export type ImportExtension = 'js' | 'none'

/** The object form of `validate`; every flag defaults to `false`. */
export type ValidateOptions = {
	/** Checks request bodies before sending, like `'request'`. */
	request?: boolean
	/** Checks success (2xx) bodies, like `'response'`. */
	response?: boolean
	/**
	 * Checks the body of every non-2xx status the document declares, by its
	 * own status, its range (`4XX`) or `default`. A body that does not match
	 * throws `SdkValidationError` instead of resolving.
	 */
	errors?: boolean
	/**
	 * Fails a checked response that carries a key the document does not
	 * declare, at any depth, naming each path (`seller.secret`,
	 * `items[0].token`). The value resolved is then the body exactly as the
	 * server sent it, never the parsed copy. Applies to the bodies `response`
	 * and `errors` check, and turns `response` on unless it is set to `false`.
	 */
	strict?: boolean
}

/** Identity function: it exists so a config file gets types without importing them. */
export function defineSdk<const T extends SdkConfig | SdkConfig[]>(
	config: T,
): T {
	return config
}
