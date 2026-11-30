// Experience and education timeline, most recent first.
//
// Every claim here should be something you can explain in an interview.
// Fields:
//   when       short label in the left column ("Now", "2025")
//   period     full date range shown under the org name
//   summary    one or two sentences: what the team/product is and your role
//   highlights grouped bullets; `area` is the small label before each one
//   stack      tools you actually used there
//   talks      optional talks/demos given there, e.g. a DevTalk:
//              { title: '...', text: 'what you presented and why it mattered' }

export const timeline = [
  {
    when: 'Now',
    current: true,
    title: 'Software Engineering Intern',
    where: 'Bajaj Finserv Health Ltd.',
    period: '2026 – present · India',
    summary:
      'Working on the engineering team behind a production healthcare portal, shipping features in React and TypeScript and owning production issues from the first alert to the fix.',
    highlights: [
      {
        area: 'Features',
        text: 'Built and maintained portal features, integrations and functionality in React and TypeScript for patients using the portal.',
      },
      {
        area: 'Production',
        text: 'Triaged and resolved live issues across the frontend, APIs and integrations, tracing them through HyperDX logs and traces and then into the source to find the root cause.',
      },
      {
        area: 'Delivery',
        text: 'Contributed to CI/CD pipeline improvements and code-quality work on the portal codebase.',
      },
      {
        area: 'Performance',
        text: 'Worked on CDN optimization for how the portal delivers its assets.',
      },
    ],
    stack: ['React', 'TypeScript', 'REST APIs', 'HyperDX', 'CI/CD', 'CDN'],
    talks: [],
  },
  {
    when: '2024–25',
    title: 'Development Team Member',
    where: 'Apple Student Community',
    period: 'Oct 2024 – May 2025 · Punjab, India',
    summary:
      'One of 10 developers in the student community’s dev team, building and running apps that other students used.',
    highlights: [
      {
        area: 'Scale',
        text: 'Built and maintained full-stack applications used by 500+ students.',
      },
      {
        area: 'Teamwork',
        text: 'Contributed to 5+ projects within a 10-member development team.',
      },
    ],
    stack: [],
    talks: [],
  },
  {
    when: '2027',
    title: 'B.E. Computer Science and Engineering',
    where: 'Chitkara University, Punjab',
    period: 'Aug 2023 – 2027 (expected) · CGPA 9.0 / 10',
    summary:
      'Data structures and algorithms, algorithm design, object-oriented programming and databases, mostly learned by shipping projects alongside coursework.',
    highlights: [
      {
        area: 'DSA',
        text: 'Solved 800+ problems across platforms, strongest in arrays, strings, trees and recursion.',
      },
    ],
    stack: [],
    talks: [],
  },
]
