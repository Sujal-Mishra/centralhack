export type Scored = { average: number | null; overall: number | null; scores: { n: number; name: string; average: number | null; max: number | null }[] }

/** In how many rounds a team has marks. */
export const marked = (t: Scored) => t.scores.filter((s) => s.average !== null).length

/** A team's average in every round it was in, and over all of them. */
export const Scores = ({ t }: { t: Scored }) => !marked(t) ? null :
  <dl className="marked">{t.scores.map((s) => <div key={s.n}><dt>{s.name}</dt><dd>{s.average === null ? <small>No marks</small> : <>{s.average}<small> of {s.max}</small></>}</dd></div>)}<div className="overall"><dt>Average</dt><dd>{t.overall}</dd></div></dl>

export type By = 'average' | 'overall'
export const SortBy = ({ by, set }: { by: By; set: (b: By) => void }) =>
  <label>Best first by<select name="by" value={by} onChange={(e) => set(e.target.value as By)}><option value="average">This round's score</option><option value="overall">Average of all rounds</option></select></label>
