// The reasoning state magpie hands back on a tool call (its thoughtSignature) means
// nothing to Google, yet the language server keeps it in the conversation and would
// send it to Google if the user switched to a Google model halfway. So the language
// server is given the stand-in Google documents for signatures from elsewhere
// (skip_thought_signature_validator), and the real value waits in a vault until the
// conversation goes back to magpie.
//
// A call is found again by its id, else by a fingerprint of its name and arguments
// taken over canonical JSON, so the order of the keys the language server keeps the
// arguments in doesn't matter.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { replaceFile } from './paths.mjs'

export const PLACEHOLDER_SIGNATURE = 'skip_thought_signature_validator'
const DAY = 24 * 60 * 60 * 1000

// The language server keeps a signature as bytes and hands it back in standard
// base64, so the stand-in comes back as skip/thought/signature/validator. Either
// spelling of base64, with or without padding, is the stand-in.
const base64Of = text => text.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '')
const STAND_IN = base64Of(PLACEHOLDER_SIGNATURE)
export function isStandIn(signature) {
  return typeof signature === 'string' && base64Of(signature) === STAND_IN
}

export function canonicalJSON(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJSON).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonicalJSON(value[k])}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

function fingerprints(call) {
  const out = []
  if (typeof call.id === 'string' && call.id) out.push(`id ${call.id}`)
  out.push(`fn ${createHash('sha256').update(canonicalJSON({ name: call.name ?? '', args: call.args ?? {} })).digest('base64url')}`)
  return out
}

export class SignatureVault {
  constructor(file, { limit = 5000, keepDays = 30 } = {}) {
    this.file = file
    this.limit = limit
    this.keepFor = keepDays * DAY
    this.entries = new Map() // fingerprint -> {sig, at}
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (saved?.v === 1 && Array.isArray(saved.entries)) {
        for (const [key, sig, at] of saved.entries) {
          if (typeof key === 'string' && typeof sig === 'string') this.entries.set(key, { sig, at: Number(at) || 0 })
        }
      }
    } catch {}
  }

  // Before a reply reaches the language server: each tool call's own signature is
  // put away and the stand-in takes its place. Returns how many were put away.
  hide(parts) {
    let kept = 0
    const at = Date.now()
    for (const part of parts || []) {
      const call = part?.functionCall
      if (!call) continue
      const sig = part.thoughtSignature
      if (typeof sig === 'string' && sig && !isStandIn(sig)) {
        for (const key of fingerprints(call)) {
          this.entries.delete(key)
          this.entries.set(key, { sig, at })
        }
        kept++
      }
      part.thoughtSignature = PLACEHOLDER_SIGNATURE
    }
    if (kept) this.#save()
    return kept
  }

  // Before a history goes to magpie: each stand-in becomes the signature it took
  // the place of, or goes, when there is none to put back.
  restore(contents) {
    let restored = 0
    let dropped = 0
    for (const content of contents || []) {
      for (const part of content?.parts || []) {
        if (!part?.functionCall || !isStandIn(part.thoughtSignature)) continue
        const found = fingerprints(part.functionCall).map(key => this.entries.get(key)).find(Boolean)
        if (found) {
          part.thoughtSignature = found.sig
          restored++
        } else {
          delete part.thoughtSignature
          dropped++
        }
      }
    }
    return { restored, dropped }
  }

  #save() {
    const oldest = Date.now() - this.keepFor
    for (const [key, entry] of this.entries) {
      if (entry.at < oldest) this.entries.delete(key)
    }
    // Map order is insertion order, and hide() re-inserts what it touches.
    while (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value)
    if (!this.file) return
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = `${this.file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, entries: [...this.entries].map(([key, e]) => [key, e.sig, e.at]) }), { mode: 0o600 })
      replaceFile(tmp, this.file)
    } catch {}
  }
}
