// Personal details shown across the site. Edit here, not in the components.

export const profile = {
  first: 'Sparsh',
  last: 'Sharma',
  badge: {
    long: 'Software development intern',
    short: 'SDE intern',
    org: 'Bajaj Finserv Health',
  },
  lede: 'Full-stack engineer building real-time web products end to end, from typed APIs and auth to payments and deployment.',
  sub: 'Computer Science at Chitkara University, class of 2027.',
  email: 'sparshs1790@gmail.com',
  github: { handle: 'sparshsharma81', url: 'https://github.com/sparshsharma81' },
  leetcode: { handle: 'spaarsh', url: 'https://leetcode.com/u/spaarsh/', solved: '800+' },
  linkedin: { handle: 'sparsh-sharma', url: 'https://www.linkedin.com/in/sparsh-sharma-7a4449296' },
  // The PDF lives in public/. To update it, replace that file and bump `updated`.
  resume: { file: 'Sparsh_Sharma_Resume.pdf', updated: 'Nov 2026', pages: 1 },
  location: 'Punjab, India',
  timeZone: 'Asia/Kolkata',
  availability: 'Open to internships and graduate software engineering roles. Email is the fastest way to reach me.',
  motto: 'Code. Learn. Break. Fix. Repeat.',
}

// The three numbers under the name in the hero. Each links to its evidence.
export const proof = [
  { value: '6', label: 'live apps', href: '#work' },
  { value: '560', label: 'commits, 9 repos', href: '#activity' },
  { value: '28', label: 'design diagrams', href: '#p-wow' },
]

export const navLinks = [
  { id: 'work', label: 'work' },
  { id: 'about', label: 'about' },
  { id: 'leetcode', label: 'leetcode' },
  { id: 'experience', label: 'experience' },
  { id: 'stack', label: 'stack' },
  { id: 'contact', label: 'contact' },
]
