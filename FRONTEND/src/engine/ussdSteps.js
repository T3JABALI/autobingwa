// "*180*5*2*AB*1*1#" -> first "*180#" (hidden), steps ["5","2",phone,"1","1"]
// "*444*#*3*1*AB*4*2#" -> first "*444#", steps ["#","3","1",phone,"4","2"]
// "*444#*3*1*AB#"      -> first "*444#", steps ["3","1",phone]
// A # may appear anywhere; only the LAST # closes the code.
export function splitUssd(template, phone) {
  const t = String(template || '').trim().replace(/\s+/g, '')
  if (!t) return null
  const body = t.replace(/^\*/, '').replace(/#$/, '')
  const parts = body.split('*').filter((p) => p !== '')
  if (parts.length === 0) return null
  let head = parts[0]
  const steps = parts.slice(1)
  const hash = head.indexOf('#')
  if (hash > 0) {
    const rest = head.slice(hash + 1)
    head = head.slice(0, hash)
    if (rest) steps.unshift(rest)
  }
  return {
    first: '*' + head + '#',
    steps: steps.map((p) => (/^ab$/i.test(p) ? phone : p)),
  }
}