/** Every admin page, grouped by when it is needed. Each note shows at the top of its page. */
export const GROUPS: { name: string; pages: [path: string, title: string, note: string][] }[] = [
  { name: 'Set up', pages: [
    ['content', 'Site content', 'What visitors see: registration dates, tracks, problem statements, timeline and FAQ.'],
    ['people', 'People', 'Make someone a judge, a display screen or an admin, or correct the name, registration number, gender or mobile number of a student.'],
  ] },
  { name: 'Run a round', pages: [
    ['rounds', 'Rounds', 'Set up a round in order, from its dates to publishing its results.'],
    ['teams', 'Teams', 'Read what teams sent and pick who qualifies.'],
    ['panels', 'Panels', 'Put judges in rooms and share the teams out.'],
    ['marks', 'Marks', 'See, enter, change and freeze marks.'],
    ['hardware', 'Hardware', 'What teams that qualified Round 0 asked for.'],
  ] },
  { name: 'Finish', pages: [
    ['winners', 'Winners', 'Choose the winners, then release them.'],
    ['certificates', 'Certificates', 'Design the certificates, then release them.'],
    ['exports', 'Exports', 'Download everything as Excel files.'],
  ] },
  { name: 'Control', pages: [
    ['safety', 'Safety', 'The correction password, deleted teams and the check for tampering.'],
    ['log', 'Activity log', 'Who did what, and when.'],
  ] },
]
export const noteFor = (title: string) => GROUPS.flatMap((g) => g.pages).find((p) => p[1] === title)?.[2]
