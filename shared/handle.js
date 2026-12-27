// The format every handle must have: 2–16 plain characters, with a letter, and too few digits for a
// phone number. Returns it with its spaces tidied, or null. The form can explain these rules. What
// the service's word filter matched is never explained.
export function tidyHandle(input) {
  if (typeof input !== 'string') return null
  const handle = input.trim().replace(/ +/g, ' ')
  return /^(?=.*[A-Za-z])[A-Za-z0-9 _-]{2,16}$/.test(handle) && handle.replace(/\D/g, '').length <= 6 ? handle : null
}
