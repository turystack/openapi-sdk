// The generator copies the runtime into every SDK it writes, as TypeScript
// source. `tsc` only emits JavaScript, so the source file is copied next to the
// compiled generator, at the same relative path it has under `src`.
import { copyFileSync, mkdirSync } from 'node:fs'

mkdirSync(new URL('../dist/runtime/', import.meta.url), { recursive: true })
copyFileSync(
	new URL('../src/runtime/client.ts', import.meta.url),
	new URL('../dist/runtime/client.ts', import.meta.url),
)
