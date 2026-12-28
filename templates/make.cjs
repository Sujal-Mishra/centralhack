// Makes the presentation templates that teams download, one for each round. To change them: edit this file, run
//   npm install --no-save pptxgenjs && node make.cjs
// and upload the new file on the Rounds page. The server's template check looks for each slide's title.
const PptxGenJS = require('pptxgenjs'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { execFileSync } = require('node:child_process')
const here = (f) => path.join(__dirname, f), OUT = process.argv[2] ?? __dirname
const NAVY = '0B1424', INK = '1C2A44', GREY = '56627A', TINT = 'EDF1F7', LINE = 'B9C3D3', STEEL = '3E5C8A', WHITE = 'FFFFFF'
const X = 0.7, W = 11.93, TOP = 1.75, BOTTOM = 6.65

async function deck(file, round, name, build) {
  const p = new PptxGenJS(); p.layout = 'LAYOUT_WIDE'; p.title = `Yantra Central Hack 2027, ${round}: ${name}`; p.author = 'Office of Students Welfare, VIT'; p.theme = { headFontFace: 'Calibri', bodyFontFace: 'Calibri' }
  p.defineSlideMaster({ title: 'Cover', background: { path: here('cover.jpg') }, objects: [
    { image: { path: here('vit.png'), x: 0.7, y: 0.45, w: 2.37, h: 0.7 } },
    { placeholder: { options: { name: 'title', type: 'title', align: 'left', x: X, y: 5.45, w: W, h: 0.75, fontSize: 36, bold: true, color: WHITE, margin: 0, valign: 'middle' }, text: '' } },
    { placeholder: { options: { name: 'team', type: 'body', x: X, y: 6.25, w: W, h: 0.6, fontSize: 20, color: 'C9D1DC', margin: 0, valign: 'middle', bullet: false }, text: '' } }] })
  p.defineSlideMaster({ title: 'Content', background: { color: WHITE }, slideNumber: { x: 12.13, y: 6.95, w: 0.5, h: 0.3, fontSize: 11, color: GREY, align: 'right' }, objects: [
    { text: { text: `Yantra Central Hack 2027, ${round}`, options: { x: X, y: 6.95, w: 8, h: 0.3, fontSize: 11, color: GREY, margin: 0, isTextBox: true } } },
    { placeholder: { options: { name: 'title', type: 'title', align: 'left', x: X, y: 0.55, w: W, h: 0.8, fontSize: 36, bold: true, color: INK, margin: 0, valign: 'middle' }, text: '' } }] })
  const cover = p.addSlide({ masterName: 'Cover' }); cover.addText(`${round}: ${name}`, { placeholder: 'title' }); cover.addText('Team name', { placeholder: 'team' })
  let s
  const box = (x, y, w, h, head, hint, o = {}) => s.addText([{ text: head, options: { bold: true, fontSize: 20, color: o.dark ? WHITE : INK, breakLine: true, paraSpaceAfter: 6 } }, { text: hint, options: { fontSize: 16, color: o.dark ? 'D5DCE8' : GREY } }], { shape: p.ShapeType.roundRect, rectRadius: 0.08, x, y, w, h, fill: { color: o.dark ? NAVY : TINT }, margin: 16, align: 'left', valign: 'top', objectName: head })
  const k = {
    slide: (title) => { s = p.addSlide({ masterName: 'Content' }); s.addText(title, { placeholder: 'title' }) },
    // Cards next to each other; the first may be dark, for the main point.
    row: (cards, { y = TOP, h = BOTTOM - y, lead = false } = {}) => { const gap = 0.35, w = (W - gap * (cards.length - 1)) / cards.length; cards.forEach(([a, b], i) => box(X + i * (w + gap), y, w, h, a, b, { dark: lead && !i })) },
    // One main card on the left, others stacked on the right.
    side: (main, others) => { const gap = 0.3, h = (BOTTOM - TOP - gap * (others.length - 1)) / others.length; box(X, TOP, 5.2, BOTTOM - TOP, ...main, { dark: true }); others.forEach(([a, b], i) => box(X + 5.55, TOP + i * (h + gap), W - 5.55, h, a, b)) },
    frame: (text, x, y, w, h) => s.addText(text, { shape: p.ShapeType.roundRect, rectRadius: 0.08, x, y, w, h, fill: { color: WHITE }, line: { color: STEEL, width: 1.5, dashType: 'dash' }, fontSize: 16, color: GREY, align: 'center', valign: 'middle', margin: 16, objectName: 'Picture goes here' }),
    picture: (text, cards) => { k.frame(text, X, TOP, 7.4, BOTTOM - TOP); const gap = 0.3, h = (BOTTOM - TOP - gap * (cards.length - 1)) / cards.length; cards.forEach(([a, b], i) => box(X + 7.75, TOP + i * (h + gap), W - 7.75, h, a, b)) },
    table: (widths, head, rows, rowH) => { const t = widths.reduce((a, b) => a + b); s.addTable([head.map((text) => ({ text, options: { bold: true, color: WHITE, fill: { color: INK }, fontSize: 16 } })), ...rows.map((r) => r.map((text, i) => ({ text, options: { bold: !i, color: i ? GREY : INK, fontSize: 16 } })))], { x: X, y: TOP, w: W, colW: widths.map((v) => (v / t) * W), rowH: [0.5, ...rows.map(() => rowH)], border: { type: 'solid', pt: 0.75, color: LINE }, valign: 'middle', margin: [0.06, 0.14, 0.06, 0.14], objectName: 'Table' }) },
    form: (rows, rowH) => { s.addTable(rows.map(([a, b]) => [{ text: a, options: { bold: true, color: INK, fill: { color: TINT }, fontSize: 16 } }, { text: b, options: { color: GREY, fontSize: 16 } }]), { x: X, y: TOP, w: W, colW: [3.4, W - 3.4], rowH, border: { type: 'solid', pt: 0.75, color: LINE }, valign: 'middle', margin: [0.06, 0.14, 0.06, 0.14], objectName: 'Team details' }) },
    team: (extra) => { k.slide('Team details'); const rows = [['Team name', 'As registered on the site'], ['Track', 'Your track'], ['Problem statement', 'Its code and title, for example AI-01'], ['Team lead', 'Name and registration number'], ['Members', 'Name and registration number of each member'], ...extra]; k.form(rows, rows.map(() => 0.72)) },
  }
  build(k)
  const to = path.join(OUT, file); await p.writeFile({ fileName: to })
  // Packed again: smaller, and without the folder entries that stop some online editors from opening it.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-')), full = path.resolve(to)
  execFileSync('unzip', ['-q', full, '-d', dir]); fs.rmSync(full)
  execFileSync('zip', ['-XDq', full, '[Content_Types].xml'], { cwd: dir }); execFileSync('zip', ['-XrDq9', full, '.', '-x', '[[]Content_Types].xml'], { cwd: dir })
  fs.rmSync(dir, { recursive: true })
}

const run = async () => {
  await deck('yantra-2027-round-0-template.pptx', 'Round 0', 'Idea presentation', (k) => {
    k.team([['Idea in one line', 'What you want to build, in one sentence']])
    k.slide('The problem'); k.row([['What is wrong today?', 'Describe the problem in two or three sentences.'], ['Who faces it?', 'Say who they are and roughly how many. Add a number and its source.'], ['How do they manage now?', 'What do people use today, and where does it fall short?']], { lead: true })
    k.slide('Our solution'); k.side(['The idea', 'Explain your solution in three or four sentences that anyone can follow. Say what it does before you say how it is made.'], [['Step 1', 'What the user does first.'], ['Step 2', 'What your system does with it.'], ['Step 3', 'What the user gets in the end.']])
    k.slide('Technical approach'); k.picture('Replace this box with a diagram of how the parts connect', [['Tools and languages', 'What you will build with, and why.'], ['Data', 'What data you need and where it comes from.'], ['Hardware, if any', 'Boards, sensors or devices. Write "None" if not needed.']])
    k.slide('What is new'); k.table([2.2, 3, 3, 3], ['Existing option', 'What it does', 'What is missing', 'What we do differently'], [1, 2, 3].map((n) => [`Option ${n}`, 'Short description', 'The gap', 'Your answer to it']), 1.1)
    k.slide('Feasibility and risks'); k.table([3, 2.4, 4], ['What could go wrong', 'How likely', 'What we will do about it'], [1, 2, 3, 4].map((n) => [`Risk ${n}`, 'Low, medium or high', 'Your plan']), 0.9)
    k.slide('Expected impact'); k.row([['Who gains', 'The people or places that benefit, and how.'], ['How we will measure it', 'One or two numbers that would show it works.'], ['Where it can go next', 'How it could reach more people after the hackathon.']])
    k.slide('References'); k.table([0.6, 5, 5], ['#', 'Source', 'What we used it for'], [1, 2, 3, 4, 5].map((n) => [String(n), 'Title and link', 'A fact, a data set or a method']), 0.75)
  })
  await deck('yantra-2027-round-1-template.pptx', 'Round 1', 'Prototype presentation', (k) => {
    k.team([['Code', 'Link to your GitHub repository']])
    k.slide('The idea so far'); k.row([['Problem', 'The problem in one or two sentences.'], ['Solution', 'What you are building, in one or two sentences.'], ['Goal for this round', 'What you planned to have working by now.']], { lead: true })
    k.slide('What works now'); k.table([3, 2.6, 4], ['Feature', 'State', 'Notes'], [1, 2, 3, 4].map((n) => [`Feature ${n}`, 'Done, partly or not yet', 'What it does today']), 0.9)
    k.slide('How it is built'); k.picture('Replace this box with your current architecture diagram', [['Tools and languages', 'What you used for each part.'], ['Hardest part', 'The technical problem that took the most work, and how you solved it.']])
    k.slide('Prototype in pictures'); k.frame('Replace this box with a screenshot or photo', 0.7, 1.75, 5.79, 3.6); k.frame('Replace this box with a second one', 6.84, 1.75, 5.79, 3.6); k.row([['What this shows', 'One line about each picture.']], { y: 5.6, h: 1.05 })
    k.slide('Tests and results'); k.table([3, 3, 3], ['What we tested', 'What we expected', 'What happened'], [1, 2, 3, 4].map((n) => [`Test ${n}`, 'Expected result', 'Actual result, with a number if you can']), 0.9)
    k.slide('What changed since Round 0'); k.row([['Kept', 'The parts of the first idea that held up.'], ['Changed', 'What you did differently, and why.'], ['Dropped', 'What you left out, and why.']])
    k.slide('What is left'); k.table([4, 2.5, 2], ['Work left', 'Who will do it', 'Done by'], [1, 2, 3, 4].map((n) => [`Task ${n}`, 'Name', 'Date or time']), 0.9)
  })
  await deck('yantra-2027-round-2-template.pptx', 'Round 2', 'Final presentation', (k) => {
    k.team([['Code and demo', 'Links to your GitHub repository and demo video']])
    k.slide('The problem'); k.row([['In one sentence', 'A sentence the judges will remember.'], ['Who faces it', 'Say who they are, with one number and its source.'], ['Why it matters now', 'What happens if nobody solves it.']], { lead: true })
    k.slide('Our solution'); k.side(['What we built', 'Two or three sentences. Start with what it does for the user.'], [['Main feature 1', 'What it does.'], ['Main feature 2', 'What it does.'], ['Main feature 3', 'What it does.']])
    k.slide('Live demo'); k.picture('Replace this box with a picture of the screen you will start from', [['What we will show', 'The steps of the demo, in order.'], ['If the demo fails', 'Link to a recorded video of the same steps.']])
    k.slide('How it is built'); k.picture('Replace this box with your final architecture diagram', [['Tools and languages', 'What you used for each part.'], ['Security and privacy', 'What data you keep and how you protect it.'], ['Hardest part', 'How you solved it.']])
    k.slide('Results'); k.row([['First number', 'What you measured, how, and with how many users or samples.'], ['Second number', 'For example speed, accuracy or cost.'], ['Third number', 'What users said or did when they tried it.']], { h: 2.3 }); k.row([['What these results tell us', 'One or two sentences. Say where it still falls short.']], { y: 4.4, h: 2.25 })
    k.slide('What makes it different'); k.table([2.4, 2.4, 2.4, 2.4], ['Compared on', 'Our solution', 'Other option 1', 'Other option 2'], ['Cost', 'Ease of use', 'Main result', 'Works without internet'].map((r) => [r, 'Your answer', 'Their answer', 'Their answer']), 0.9)
    k.slide('Cost and rollout'); k.row([['Cost', 'What it takes to build one and to run it for a month.'], ['First users', 'Where you would start, and with whom.'], ['Next six months', 'The next steps if you keep going.']])
    k.slide('Who did what'); k.table([2.6, 3, 4], ['Member', 'Role', 'What they built'], [1, 2, 3, 4, 5].map((n) => [`Member ${n}`, 'Role', 'Their part of the work']), 0.75)
  })
}
run()
