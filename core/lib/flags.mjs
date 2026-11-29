// The two Mendel flags in v1internal:listExperiments the endpoint rewrites.

// Orchestrator Settings, and the Orchestrator menu of the model picker, offer for
// each role the catalogue entries whose id (less a -low/-medium/-high/-xhigh/-max
// suffix) this flag lists: a JSON string, {"orchestrators": [...], "executors": [...]}.
// magpie's ids join its lists after Google's own, so Google's stay the defaults.
export const ROLES_FLAG = 'orchestrator-model-roles'

// Once this flag is true the language server polls its flags from
// aicode.googleapis.com, which CLOUD_CODE_URL doesn't move, and its next poll brings
// the roles back without magpie's ids. Kept false, its polls stay on Cloud Code's
// listExperiments: the route every language server starts on.
export const AICODE_MENDEL_FLAG = 'use-aicode-mendel'

// Every id an entry of these families can be matched by: the variant ids, since a
// level the picker doesn't strip (-none, -ultra) is matched whole, and the family ids.
export function roleIds(families) {
  return [...new Set(families.flatMap(f => [f.group, ...f.variants.map(v => v.id)]))]
}

export function injectRoles(response, families, roles = 'both') {
  const result = { response, found: false, added: 0 }
  if (roles === 'off' || !families.length || !Array.isArray(response?.flags)) return result
  const ids = roleIds(families)
  const flags = response.flags.map(flag => {
    if (flag?.name !== ROLES_FLAG || typeof flag.stringValue !== 'string') return flag
    result.found = true
    let value
    try {
      value = JSON.parse(flag.stringValue)
    } catch {
      return flag
    }
    if (!Array.isArray(value?.orchestrators) || !Array.isArray(value?.executors)) return flag
    const extend = list => list.concat(ids.filter(id => !list.includes(id)))
    result.added = ids.length
    return {
      ...flag,
      stringValue: JSON.stringify({
        ...value,
        orchestrators: roles === 'both' ? extend(value.orchestrators) : value.orchestrators,
        executors: extend(value.executors),
      }),
    }
  })
  if (result.added) result.response = { ...response, flags }
  return result
}

export function keepMendelOnCloudCode(response) {
  if (!Array.isArray(response?.flags) || !response.flags.some(f => f?.name === AICODE_MENDEL_FLAG && f.boolValue === true)) {
    return { response, changed: false }
  }
  return {
    response: { ...response, flags: response.flags.map(f => (f?.name === AICODE_MENDEL_FLAG ? { ...f, boolValue: false } : f)) },
    changed: true,
  }
}
