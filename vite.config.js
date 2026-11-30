import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { getLeetCodeCached } from './server/leetcode.js'

// Serves /api/leetcode locally (npm run dev / preview) the same way the
// Vercel function in api/leetcode.js does in production.
function leetcodeApi() {
  const handler = async (req, res) => {
    try {
      const data = await getLeetCodeCached()
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(data))
    } catch (err) {
      res.statusCode = 502
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ error: String(err?.message || err) }))
    }
  }
  return {
    name: 'leetcode-api',
    configureServer(server) {
      server.middlewares.use('/api/leetcode', handler)
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/leetcode', handler)
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), leetcodeApi()],
})
