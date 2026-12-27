import { DataSet, RegExpMatcher, englishDataset, englishRecommendedTransformers, pattern } from 'obscenity'
import { tidyHandle } from '../../shared/handle.js'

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
  pattern`|kys|`, pattern`kilyourself`, pattern`killyourself`, pattern`kilurself`, pattern`killurself`,
  pattern`siegheil`, pattern`whitepower`, pattern`killjews`, pattern`killthejews`, pattern`gasjews`, pattern`gasthejews`,
  pattern`|hitier` // "hltler", once its l is read as an i
]

// Real words and names the dataset trips over.
const ALLOW = [
  'shiitake', 'pussycat', 'pussy cat', 'fukuoka', 'fukui', 'fagan', 'van dyke', 'vandyke', 'tit mouse', 'titmouse'
]

// Squeezing repeats would hide these, and digits here are not letters in disguise.
const EXACT = /k{3}|1488/i

// Whole names that could pass for the people who run the boards. "The Admin" and "Adm1n" count too.
const OFFICIAL = new Set([
  'admin', 'administrator', 'moderator', 'mod', 'owner', 'staff', 'official', 'support', 'system',
  'dills122', 'shwimpdev', 'shwimpofficial'
])
const DIGITS = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's' }
function isOfficial(fold) {
  const name = fold.replace(/[ _-]/g, '')
  const letters = name.replace(/[01345]/g, (digit) => DIGITS[digit]).replace(/^the/, '')
  return OFFICIAL.has(name) || OFFICIAL.has(letters)
}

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
  // Some use l for i, and q for g. An l beside an i is a real one, as in "flicker" or "sharklike".
  const lookalikes = (text) => letters(text).replace(/(?<!i)l(?!i)/gi, 'i').replace(/q/gi, 'g')
  return [handle, spaced, joined, letters(spaced), letters(joined), lookalikes(spaced), lookalikes(joined)]
    .some((text) => matcher.hasMatch(text))
}

export function cleanHandle(input) {
  const handle = tidyHandle(input)
  if (!handle) return { ok: false }
  const fold = handle.toLowerCase()
  if (isOfficial(fold) || isRude(handle)) return { ok: false }
  return { ok: true, handle, fold }
}
