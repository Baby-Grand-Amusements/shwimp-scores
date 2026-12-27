import { DataSet, RegExpMatcher, englishDataset, englishRecommendedTransformers, pattern } from 'obscenity'

// Words the English dataset leaves out or can't match. Letters other than b, e, g, l, o and s
// are written once: the matcher squeezes repeats before comparing, so "jizz" arrives as "jiz".
// `|` marks the edge of a word.
const BLOCK = [
  pattern`phuck`, pattern`phuk|`, pattern`biatch`, pattern`dumbass`, pattern`jackass`, pattern`buthole`,
  pattern`jiz`, pattern`milf`, pattern`|boner`, pattern`schlong`, pattern`scrotum`, pattern`rimjob`, pattern`bukake`,
  pattern`queef`, pattern`|clit|`, pattern`|clits|`, pattern`clitoris`, pattern`|nonce|`, pattern`|stfu|`,
  pattern`nazi|`, pattern`nazis|`, pattern`hitler`, pattern`himler`, pattern`goebbels`, pattern`swastika`,
  pattern`|spic|`, pattern`|spics|`, pattern`|coon|`, pattern`|coons|`, pattern`|gook`, pattern`|paki|`, pattern`|pakis|`,
  pattern`beaner`, pattern`wetback`, pattern`raghead`, pattern`towelhead`,
  pattern`|pedo|`, pattern`|pedos|`, pattern`pedophil`, pattern`paedo`, pattern`molest`,
  pattern`|kys|`, pattern`kilyourself`, pattern`killyourself`
]

// Real words and names the dataset trips over.
const ALLOW = [
  'shiitake', 'pussycat', 'pussy cat', 'fukuoka', 'fukui', 'fagan', 'van dyke', 'vandyke', 'tit mouse', 'titmouse'
]

// Squeezing repeats would hide these, and digits here are not letters in disguise.
const EXACT = /k{3}|1488/i

const OFFICIAL = new Set(['admin', 'moderator', 'mod'])

const words = new DataSet().addAll(englishDataset)
for (const term of BLOCK) words.addPhrase((phrase) => phrase.addPattern(term))
words.addPhrase((phrase) => ALLOW.reduce((all, term) => all.addWhitelistedTerm(term), phrase))
const matcher = new RegExpMatcher({ ...words.build(), ...englishRecommendedTransformers })

function isRude(handle) {
  const spaced = handle.replace(/[_-]/g, ' ')
  const joined = handle.replace(/[ _-]/g, '')
  if (EXACT.test(joined)) return true
  // The package reads 0, 1, 3, 4, 5, 6 and 7 as letters, but not these two.
  const letters = (text) => text.replaceAll('8', 'b').replaceAll('9', 'g')
  return [handle, spaced, joined, letters(spaced), letters(joined)].some((text) => matcher.hasMatch(text))
}

export function cleanHandle(input) {
  if (typeof input !== 'string') return { ok: false }
  const handle = input.trim().replace(/ +/g, ' ')
  if (!/^(?=.*[A-Za-z])[A-Za-z0-9 _-]{2,16}$/.test(handle)) return { ok: false }
  if (handle.replace(/\D/g, '').length > 6) return { ok: false }
  const fold = handle.toLowerCase()
  if (OFFICIAL.has(fold.replace(/[ _-]/g, '')) || isRude(handle)) return { ok: false }
  return { ok: true, handle, fold }
}
