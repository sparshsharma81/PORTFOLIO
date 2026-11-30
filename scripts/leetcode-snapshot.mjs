// Saves a copy of the live LeetCode stats into src/data/leetcode-snapshot.json.
// The site shows this snapshot instantly and whenever the live API is
// unreachable, then swaps in live numbers. Run: npm run leetcode:snapshot

import { writeFileSync } from 'node:fs'
import { fetchLeetCode } from '../server/leetcode.js'

const data = await fetchLeetCode()
const out = new URL('../src/data/leetcode-snapshot.json', import.meta.url)
writeFileSync(out, JSON.stringify(data, null, 2) + '\n')
console.log(`Saved snapshot: ${data.solved.all} solved, fetched ${data.fetchedAt}`)
