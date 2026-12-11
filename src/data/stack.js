// Skills with context: where each one was used and since when.

export const coreStack = [
  { skill: 'JavaScript', usedIn: 'SpicyTaste, Chat, EduConnect, CareCall, BEE, Aura++', since: 2024 },
  { skill: 'React', usedIn: 'Chat, Aura++, EduConnect, CareCall, WOW', since: 2025 },
  { skill: 'Node.js and Express', usedIn: 'Chat, BEE, Aura++', since: 2025 },
  { skill: 'MongoDB', usedIn: 'Chat, BEE, Aura++', since: 2025 },
  { skill: 'Socket.IO', usedIn: 'Chat, Aura++', since: 2025 },
  { skill: 'Next.js', usedIn: 'EduConnect, CareCall, WOW', since: 2025 },
  { skill: 'TypeScript', usedIn: 'WOW, internship at Bajaj Finserv Health', since: 2026 },
  { skill: 'Java', usedIn: 'Java guide, Job portal', since: 2024 },
  { skill: 'Tailwind CSS', usedIn: 'Chat, Aura++, EduConnect, CareCall, WOW', since: 2025 },
]

export const alsoShipped = [
  { area: 'frontend', items: 'Redux Toolkit, Zustand, TanStack Query, shadcn/ui' },
  { area: 'backend', items: 'Hono, Spring Boot, REST APIs, JWT auth' },
  { area: 'data', items: 'PostgreSQL, MySQL, Redis, Prisma, JPA and Hibernate' },
  { area: 'perf', items: 'k6 and autocannon load tests, pino logging, rate limiting' },
  { area: 'platforms', items: 'Appwrite, Clerk, Cloudinary, Vonage, Vercel, Render, Docker, AWS' },
  { area: 'also', items: 'Python, C and C++, Git, Postman, Linux' },
]

// Non-blank lines in the six main repos, excluding dependencies,
// build output and generated UI components.
export const cloc = {
  repos: 'aura wow educonnect carecall chat job-portal',
  rows: [
    { language: 'JavaScript', files: 217, lines: 21353 },
    { language: 'TypeScript', files: 143, lines: 8093 },
    { language: 'CSS', files: 8, lines: 1353 },
    { language: 'HTML', files: 18, lines: 764 },
    { language: 'Java', files: 14, lines: 503 },
    { language: 'Prisma', files: 2, lines: 228 },
  ],
}
