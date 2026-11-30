// Fetches a public LeetCode profile from leetcode.com/graphql and trims it to
// what the portfolio shows. Used by api/leetcode.js (Vercel), the Vite dev and
// preview servers, and scripts/leetcode-snapshot.mjs.
//
// LeetCode blocks browser requests (no CORS), so this must run server-side.

export const LEETCODE_USER = 'spaarsh'

const ENDPOINT = 'https://leetcode.com/graphql'

const PROFILE_QUERY = `
query profile($u: String!) {
  allQuestionsCount { difficulty count }
  matchedUser(username: $u) {
    username
    profile { ranking }
    submitStatsGlobal {
      acSubmissionNum { difficulty count submissions }
      totalSubmissionNum { difficulty count submissions }
    }
    badges { displayName icon creationDate }
    languageProblemCount { languageName problemsSolved }
    tagProblemCounts {
      advanced { tagName problemsSolved }
      intermediate { tagName problemsSolved }
      fundamental { tagName problemsSolved }
    }
    userCalendar { streak totalActiveDays submissionCalendar }
  }
  userContestRanking(username: $u) { attendedContestsCount rating globalRanking topPercentage }
  recentAcSubmissionList(username: $u, limit: 12) { title titleSlug timestamp lang }
}`

async function gql(query, variables) {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      referer: 'https://leetcode.com/',
      'user-agent': 'Mozilla/5.0 (portfolio stats)',
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(10000),
  })
  if (!res.ok) throw new Error(`LeetCode responded ${res.status}`)
  const json = await res.json()
  if (json.errors?.length) throw new Error(json.errors[0].message)
  return json.data
}

const byDifficulty = (list) => Object.fromEntries((list ?? []).map((x) => [x.difficulty.toLowerCase(), x]))
const DAY = 86400

function currentStreak(activeDays) {
  // A streak is still alive if the last solve was today or yesterday (UTC).
  let day = Math.floor(Date.now() / 1000 / DAY)
  if (!activeDays.has(day)) day -= 1
  let n = 0
  while (activeDays.has(day)) {
    n++
    day--
  }
  return n
}

export function normalize(data, difficulties = {}) {
  const user = data.matchedUser
  if (!user) throw new Error('LeetCode user not found')

  const ac = byDifficulty(user.submitStatsGlobal.acSubmissionNum)
  const all = byDifficulty(user.submitStatsGlobal.totalSubmissionNum)
  const totals = byDifficulty(data.allQuestionsCount)

  const cal = JSON.parse(user.userCalendar?.submissionCalendar || '{}')
  const calendar = Object.entries(cal)
    .map(([ts, count]) => [Math.floor(Number(ts) / DAY), count])
    .sort((a, b) => a[0] - b[0])
  const active = new Set(calendar.filter(([, c]) => c > 0).map(([d]) => d))

  const tags = Object.values(user.tagProblemCounts ?? {})
    .flat()
    .sort((a, b) => b.problemsSolved - a.problemsSolved)
    .slice(0, 10)
    .map((t) => ({ name: t.tagName, solved: t.problemsSolved }))

  const contest = data.userContestRanking
  return {
    username: user.username,
    fetchedAt: new Date().toISOString(),
    solved: {
      all: ac.all?.count ?? 0,
      easy: ac.easy?.count ?? 0,
      medium: ac.medium?.count ?? 0,
      hard: ac.hard?.count ?? 0,
    },
    total: {
      all: totals.all?.count ?? 0,
      easy: totals.easy?.count ?? 0,
      medium: totals.medium?.count ?? 0,
      hard: totals.hard?.count ?? 0,
    },
    acceptance: all.all?.submissions ? Math.round((ac.all.submissions / all.all.submissions) * 1000) / 10 : null,
    submissions: ac.all?.submissions ?? 0,
    ranking: user.profile?.ranking ?? null,
    contest:
      contest && contest.attendedContestsCount > 0
        ? {
            rating: Math.round(contest.rating),
            attended: contest.attendedContestsCount,
            topPercentage: contest.topPercentage,
            globalRanking: contest.globalRanking,
          }
        : null,
    streak: { max: user.userCalendar?.streak ?? 0, current: currentStreak(active) },
    activeDays: user.userCalendar?.totalActiveDays ?? active.size,
    calendar,
    topics: tags,
    languages: (user.languageProblemCount ?? [])
      .sort((a, b) => b.problemsSolved - a.problemsSolved)
      .map((l) => ({ name: l.languageName, solved: l.problemsSolved })),
    badges: (user.badges ?? []).map((b) => ({
      name: b.displayName,
      icon: b.icon?.startsWith('http') ? b.icon : `https://leetcode.com${b.icon}`,
      date: b.creationDate,
    })),
    recent: (data.recentAcSubmissionList ?? []).map((s) => ({
      title: s.title,
      slug: s.titleSlug,
      ts: Number(s.timestamp),
      lang: s.lang,
      difficulty: difficulties[s.titleSlug]?.difficulty ?? null,
      id: difficulties[s.titleSlug]?.questionFrontendId ?? null,
    })),
  }
}

// One extra round trip for the difficulty and number of each recent problem.
async function recentDifficulties(list) {
  const slugs = [...new Set((list ?? []).map((s) => s.titleSlug))].filter((s) => /^[a-z0-9-]+$/.test(s))
  if (!slugs.length) return {}
  const query = `query { ${slugs
    .map((slug, i) => `q${i}: question(titleSlug: "${slug}") { titleSlug difficulty questionFrontendId }`)
    .join('\n')} }`
  try {
    const data = await gql(query, {})
    return Object.fromEntries(Object.values(data).filter(Boolean).map((q) => [q.titleSlug, q]))
  } catch {
    return {}
  }
}

export async function fetchLeetCode(username = LEETCODE_USER) {
  const data = await gql(PROFILE_QUERY, { u: username })
  const difficulties = await recentDifficulties(data.recentAcSubmissionList)
  return normalize(data, difficulties)
}

// Small in-memory cache for the long-running dev/preview server.
let cached = null
export async function getLeetCodeCached(maxAgeMs = 5 * 60 * 1000) {
  if (cached && Date.now() - cached.at < maxAgeMs) return cached.data
  const data = await fetchLeetCode()
  cached = { at: Date.now(), data }
  return data
}
