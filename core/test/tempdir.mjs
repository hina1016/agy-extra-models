// Temp folders for the tests, taken out when the test process exits: node --test runs
// each test file in a process of its own, bun test runs them all in one. A folder that
// something still holds open (on Windows) is left for the system to clear.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const made = []

process.on('exit', () => {
  for (const dir of made) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {}
  }
})

export function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  made.push(dir)
  return dir
}
