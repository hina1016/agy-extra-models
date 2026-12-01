// What status, setup, on and uninstall ask the local endpoint, against a real one: its
// health, and its exit with the control token. They ask over node:http, as the
// supervisor does (core/lib/local.mjs): the endpoint refuses Node's own fetch, which
// adds Sec-Fetch-Mode, as a browser's request.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createProxy } from '../core/lib/proxy.mjs'
import { NAME, HEALTH_PATH } from '../core/lib/paths.mjs'
import { contextOf } from '../src/cli.mjs'
import { endpointHealth, stopEndpoint } from '../src/manage.mjs'

test('the commands reach a real endpoint: its health, and its exit with the token', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-extra-manage-'))
  const data = path.join(home, 'data')
  fs.mkdirSync(data)
  fs.writeFileSync(path.join(data, 'control.token'), 'the-token')
  let exits = 0
  const endpoint = createProxy({
    stateFile: path.join(data, 'state.json'), dataDir: data, options: { upstream: 'http://127.0.0.1:9' }, token: 'the-token',
    onExit: () => {
      exits++
      endpoint.close()
    },
  })
  const { port } = await endpoint.listen(0)
  t.after(() => endpoint.close())

  assert.equal((await fetch(`http://127.0.0.1:${port}${HEALTH_PATH}`)).status, 403, "Node's fetch is refused")
  const health = await endpointHealth(port)
  assert.equal(health.name, NAME)
  assert.equal(health.port, port)

  const ctx = contextOf({ env: { HOME: home, AGY_NATIVE_DATA: data, LANG: 'en_US.UTF-8' }, out() {}, err() {}, ask: async () => '' })
  assert.equal(await stopEndpoint(ctx, port), true, 'gone once asked')
  assert.equal(exits, 1)
  assert.equal(await endpointHealth(port), undefined)
})
