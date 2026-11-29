// Every catalogue entry names a model enum the language server knows. For models it
// only learns of at run time it has MODEL_PLACEHOLDER_M0…M1650 (2.36.0), and Google's
// own entries take some of them (M18–M681 on 2026-11-29). The picked model of a
// conversation and a saved Orchestrator setting are kept as that enum, so an entry
// must keep its number: a number is bound to an entry id once and kept on disk.
//
// A new id starts looking at a number derived from the id itself, then takes the
// next free one, so ids spread over BAND instead of crowding its start.
import fs from 'node:fs'
import path from 'node:path'

export const BAND = Object.freeze({ from: 1000, to: 1650 })
const SIZE = BAND.to - BAND.from + 1

export function placeholderEnum(n) {
  return `MODEL_PLACEHOLDER_M${n}`
}

export function placeholderNumber(value) {
  const match = /^MODEL_PLACEHOLDER_M(\d+)$/.exec(value || '')
  return match ? Number(match[1]) : undefined
}

function inBand(n) {
  return Number.isInteger(n) && n >= BAND.from && n <= BAND.to
}

function fnv1a(text) {
  let h = 0x811c9dc5
  for (const byte of Buffer.from(text, 'utf8')) {
    h ^= byte
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h
}

const today = () => new Date().toISOString().slice(0, 10)

export class PlaceholderPool {
  // `legacy` is an older {id: number} file whose bindings are taken over once.
  constructor(file, { legacy } = {}) {
    this.file = file
    this.bindings = {}
    let loaded = false
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (saved?.v === 1 && saved.bindings && typeof saved.bindings === 'object') {
        this.bindings = saved.bindings
        loaded = true
      }
    } catch {}
    if (!loaded && legacy) {
      try {
        const old = JSON.parse(fs.readFileSync(legacy, 'utf8'))
        for (const [id, n] of Object.entries(old || {})) {
          if (Number.isInteger(n)) this.bindings[id] = { n, seen: today() }
        }
        if (Object.keys(this.bindings).length) this.#save()
      } catch {}
    }
  }

  // Numbers for ids, none of them one of `taken` (Google's). An id keeps its number
  // unless Google has started to use it.
  bind(ids, taken = []) {
    const google = new Set(taken)
    const out = new Map()
    const claimed = new Set()
    let changed = false
    const day = today()
    for (const id of ids) {
      const b = this.bindings[id]
      if (b && inBand(b.n) && !google.has(b.n) && !claimed.has(b.n)) {
        out.set(id, b.n)
        claimed.add(b.n)
        if (b.seen !== day) {
          b.seen = day
          changed = true
        }
      }
    }
    for (const id of ids) {
      if (out.has(id)) continue
      const n = this.#free(id, ids, google, claimed)
      if (n === undefined) continue
      this.bindings[id] = { n, seen: day }
      out.set(id, n)
      claimed.add(n)
      changed = true
    }
    if (changed) this.#save()
    return out
  }

  #free(id, wanted, google, claimed) {
    const bound = new Set(Object.values(this.bindings).map(b => b.n))
    const start = fnv1a(id) % SIZE
    for (let k = 0; k < SIZE; k++) {
      const n = BAND.from + ((start + k) % SIZE)
      if (!google.has(n) && !claimed.has(n) && !bound.has(n)) return n
    }
    // The band is full: take the number of the id not asked for that was seen longest ago.
    const asked = new Set(wanted)
    const spare = Object.entries(this.bindings)
      .filter(([other, b]) => !asked.has(other) && inBand(b.n) && !google.has(b.n) && !claimed.has(b.n))
      .sort((a, b) => (a[1].seen < b[1].seen ? -1 : a[1].seen > b[1].seen ? 1 : 0))[0]
    if (!spare) return undefined
    delete this.bindings[spare[0]]
    return spare[1].n
  }

  // A failed write keeps this run's numbers; the catalogue is served either way.
  #save() {
    if (!this.file) return
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = `${this.file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, bindings: this.bindings }), { mode: 0o600 })
      fs.renameSync(tmp, this.file)
    } catch {}
  }
}
