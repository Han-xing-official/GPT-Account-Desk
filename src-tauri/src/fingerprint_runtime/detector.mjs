// Pure scoring adapter for the integrity-pinned lmfpd package. No network transport.
import {parseNumbers} from './node_modules/lmfpd/bin/fpd-556edn2s.js'
import {minimumNumbers} from './node_modules/lmfpd/bin/fpd-3vv13cx6.js'
import {runDetection, readDetector, readJson, serializeResult} from './node_modules/lmfpd/bin/fpd-rx6pg6c2.js'

const prompts = []
const replies = new Promise((resolve, reject) => {
  let input = ''
  process.stdin.resume()
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', part => { input += part })
  process.stdin.once('end', () => {
    try { resolve(JSON.parse(input)) } catch { reject(new Error('Missing samples')) }
  })
})
async function sample(_options, challenge) {
  const startedAt = Date.now()
  const index = prompts.push(challenge.prompt) - 1
  if (prompts.length === 3) process.stdout.write(JSON.stringify(prompts) + '\n')
  const {text: rawText, error} = (await replies)[index]
  const expectedCount = challenge.expected_count
  const numbers = parseNumbers(rawText)
  const count = Math.min(numbers.length, expectedCount)
  const failure = error || (count < minimumNumbers(expectedCount) ? 'Too few valid numbers.' : undefined)
  return {
    startedAt, finishedAt: Date.now(), expectedCount, count, rawText,
    text: numbers.slice(0, count).join(', '), error: failure,
    state: failure ? 'failed' : numbers.length > count ? 'truncated' : 'complete'
  }
}
const options = {count: 3, repeat: 1, parallel: 3, strict: false, tokenizer: false,
  config: {model:process.argv[2], effort:process.argv[3]}}
const bank = await readJson('./node_modules/lmfpd/data/unified_bank.json')
const result = await runDetection(options, bank, await readDetector(), () => {},
  new AbortController().signal, undefined, undefined, sample)
process.stdout.write(serializeResult(result, options, bank))
