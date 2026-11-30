import { timeline } from '../data/experience.js'
import Section from './Section.jsx'
import ActivityHeatmap from './ActivityHeatmap.jsx'
import './Experience.css'

export default function Experience() {
  return (
    <Section id="experience" command="git log --oneline" subtitle="Experience, education and how I've been building">
      <div className="timeline">
        {timeline.map((entry) => (
          <article className={entry.current ? 'tl current' : 'tl'} key={entry.title}>
            <div className="when">{entry.when}</div>
            <div>
              <h3>{entry.title}</h3>
              <div className="where">{entry.where}</div>
              {entry.period && <div className="period">{entry.period}</div>}
              {entry.summary && <p className="summary">{entry.summary}</p>}

              {entry.highlights?.length > 0 && (
                <ul className="highlights">
                  {entry.highlights.map((h) => (
                    <li key={h.text}>
                      {h.area && <span className="area">{h.area}</span>}
                      <span>{h.text}</span>
                    </li>
                  ))}
                </ul>
              )}

              {entry.talks?.length > 0 && (
                <div className="talks">
                  {entry.talks.map((t) => (
                    <div className="talk" key={t.title}>
                      <div className="talk-label">talk</div>
                      <h4>{t.title}</h4>
                      {t.text && <p>{t.text}</p>}
                    </div>
                  ))}
                </div>
              )}

              {entry.stack?.length > 0 && (
                <ul className="tags" aria-label="Tools used">
                  {entry.stack.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              )}
            </div>
          </article>
        ))}
      </div>
      <ActivityHeatmap />
    </Section>
  )
}
