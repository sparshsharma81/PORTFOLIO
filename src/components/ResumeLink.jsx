import { profile } from '../data/profile.js'
import { resumeUrl } from '../lib/browser.js'

function DownloadIcon() {
  return (
    <svg className="dl-icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        d="M8 2v8m0 0L4.5 6.5M8 10l3.5-3.5M2.5 13.5h11"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** A link that downloads the resume PDF. */
export default function ResumeLink({ className, children = 'Download resume', icon = true }) {
  return (
    <a
      className={className}
      href={resumeUrl}
      download={profile.resume.file}
      type="application/pdf"
      aria-label={`Download Sparsh Sharma's resume (PDF, ${profile.resume.pages} page)`}
    >
      {icon && <DownloadIcon />}
      {children}
    </a>
  )
}
