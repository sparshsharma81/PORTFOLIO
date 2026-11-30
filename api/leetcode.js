// Vercel serverless function: GET /api/leetcode
// Returns live LeetCode stats for the portfolio owner. The username is fixed,
// so this is not an open proxy. Vercel's CDN caches the response for 30 minutes
// and serves the stale copy for up to a day while it refreshes.

import { fetchLeetCode } from '../server/leetcode.js'

export default async function handler(req, res) {
  try {
    const data = await fetchLeetCode()
    res.setHeader('Cache-Control', 'public, s-maxage=1800, stale-while-revalidate=86400')
    res.status(200).json(data)
  } catch (err) {
    res.setHeader('Cache-Control', 'no-store')
    res.status(502).json({ error: String(err?.message || err) })
  }
}
