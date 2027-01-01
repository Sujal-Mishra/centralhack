# Yantra Central Hack 2027: build plan

Status: **All seven phases are built and tested on this computer.** Still to try with real accounts: Google sign-in, Supabase and email (see `docs/SETUP.md`). Removing gender and reg. no. six months after the event (Q12) is a manual step for now.

Source: `HACKATHON REQUIRMENTS.docx` plus the instructions in chat. This is a new build; no code is taken from the earlier platform. Only the silver logo animation is carried over.

---

## 1. Points to settle

The document leaves these open or says two different things. Rows marked **Decided** are settled. Work can start on the suggested choice for the rest, except where marked **needed**.

| # | Question | Suggested choice |
|---|---|---|
| Q1 | Database | **Decided:** Supabase now, then PostgreSQL on your own server. Only standard PostgreSQL features are used, so the move is a copy of the data and one setting |
| Q2 | **Needed:** the default admin's Google email, which can never be changed from the site | None. You must give this |
| Q3 | Staff sign-in | **Decided:** Google sign-in, VIT addresses only. Participants `@vitstudent.ac.in`; judges, admins and display screens `@vit.ac.in` or `@vitstudent.ac.in`, once an admin gives the role. Outside judges can't sign in without a VIT address |
| Q4 | Description length: 200-300 words in one place, 200-250 in another | 100-300 (minimum lowered from 200 on 26 Dec 2026), checked on the server |
| Q5 | "One woman" per team | At least one, checked when the team submits Round 0, since a team can't be complete on the day it is created |
| Q6 | "PPT has to be in the same template format", but teams submit a Drive link | **Decided:** the site opens the shared presentation and refuses it if a slide the admin chose is missing or not filled in. It can't judge the design, so admins still look at that |
| Q7 | What participants see when results are published | **Decided:** qualified or not. No marks, comments or rubric |
| Q8 | Several judges mark one team | The team's score is the average of its panel's judges |
| Q9 | Can a team change track or problem statement? | The lead can, until Round 0 is submitted |
| Q10 | Limit on teams per problem statement | Optional, set by admin, off by default |
| Q11 | What the display screen shows | Team name, panel and room only. No marks |
| Q12 | How long to keep personal data after the event | 6 months, then remove gender and reg. no. Confirm with Student Welfare |

## 2. What to provide

| Item | When it's needed |
|---|---|
| Default admin email (Q2) | Before Phase 1 |
| Supabase project (free to start), with its connection details placed in `deploy/secrets/`. **Decided:** the CENTRAL HACK project, free plan, Ireland. Each request makes one or two trips to it, about 0.2 to 0.4 seconds from Vellore | Phase 1. Local PostgreSQL is used until it exists, and always for automated tests |
| Google Cloud project with an OAuth client ID and secret | End of Phase 1. A local-only test sign-in is used until then |
| SMTP account for sending email: host, port, username, password and "from" address, plus its daily sending limit. **You will provide this**; the details go in `deploy/secrets/` | Phase 4, for reset codes. A local test inbox is used until then |
| Domain name | Deployment |
| Server details: CPU cores, memory, disk, operating system | Before the load test |
| A second place for backups, away from the server | Deployment |
| VIT and Yantra logos, with permission to use them | Phase 2 |
| Real tracks, problem statements, FAQ, timeline, dates and prizes | Before launch, typed in through the admin panel. Marked sample text until then |
| Certificate background and signatures | Before release. Designed placeholders until then |

**Never send passwords or client secrets in chat.** They go straight into files in `deploy/secrets/`, which I'll name for you.

---

## 3. Technology

| Part | Choice | Why |
|---|---|---|
| Frontend | React, TypeScript, Vite, three.js | Named in the document; the 3D is loaded separately so pages appear first |
| Backend | Go | Named in the document; handles many users on a small server |
| Database | PostgreSQL 17 with row-level security | Named in the document |
| Cache and limits | Redis | Cached public pages, rate limits, live updates between servers |
| Live updates | Server-sent events | Screens only receive data, so this gives a live connection with automatic reconnect and less to secure than two-way sockets |
| Web server | Caddy | Automatic HTTPS and security headers |
| Packaging | Docker Compose | One command on your own server |

```
CODE/
  frontend/     website, admin panel, judge and display pages
  backend/      Go API and background worker
  database/     tables, security rules, migrations
  deploy/       Docker, web server, backup, secrets (never shared)
  tests/        end-to-end, security and load tests
  docs/         admin guide, judge guide, deployment, recovery
```

---

## 4. Functional requirements

### Sign-in and profile
- **F1** Google sign-in. Participants only from `@vitstudent.ac.in`, staff only from VIT addresses, checked on the server.
- **F2** At first sign-in: gender and registration number. Capitals, format `24BCE1234` (`^[0-9]{2}[A-Z]{3}[0-9]{4}$`), unique.
- **F3** Participants can edit the reg. no. until Round 0 opens. After that only an admin can, and it is logged.
- **F4** Admin sets roles: participant, judge, display, admin. The default admin can't be edited or removed by anyone.

### Teams
- **F5** Lead picks a track and problem statement and creates a team. Name is unique and in capitals.
- **F6** Unique random letter-and-number team code. Teammates join with it. The lead can replace a leaked code.
- **F7** 2 to 5 members, at least one woman. One team per person.
- **F8** Lead can remove members until Round 0 is submitted. Then the team is locked: no joining, leaving or removing.
- **F9** Team page: members, code, track, problem statement, round status, deadlines and results.

### Tracks, rounds and content (admin)
- **F10** Create tracks, and problem statements in each.
- **F11** Upload a PPT template per round. All team members can download it.
- **F12** Per round: opening time, deadline, required submissions (GitHub, PPT, deployment, other links), and whether missing the deadline disqualifies.
- **F13** Rubric per round, never sent to participants.
- **F14** Edit the FAQ, timeline, scrolling top bar, registration dates and the open/closed message.
- **F15** Deadlines shown on the public timeline and dashboard with a countdown.

### Submissions and qualifying
- **F16** Round 0: Drive link to the PPT with viewing access, and a 100-300 word description.
- **F17** Later rounds use the fields the admin configured.
- **F18** Admin table: team, members, description, View button for the PPT, Qualify button.
- **F19** Pick the top N teams overall or in each track, with or without submissions. Qualified teams move to the next round.
- **F20** Participants see results only after the admin publishes that round.
- **F41** Admin declares winners and ranks, overall or per track. Hidden until released, and sealed as in F40.

### Judging
- **F21** Several panels per track, several judges per panel. All judges in a panel mark the same teams.
- **F22** Even automatic distribution of teams, then drag and drop to correct it. A keyboard alternative is included.
- **F23** Judges see only their panel's teams and their own marks/comments for the current round (no team submissions or comments from earlier rounds). Comments are optional.
- **F24** Freeze when all marks are entered. Frozen marks can't be edited by anyone.
- **F25** Correction needs the password set by the admin. The old mark is kept beside the new one, with who and when.
- **F26** That password can be reset with an emailed code. The recovery email is set once and can't be changed.
- **F27** Admin closes marks entry for each round.
- **F28** The next team's page is loaded in advance, so there is no wait between teams.

### Live display
- **F29** Display role: every panel on one page with the current team, the next team, and the three after that, coloured by state.
- **F30** Moves on by itself when every judge of the panel has saved the team's marks. Reconnects by itself after a network drop.

### Exports (Excel)
- **F31** Export registrations, scores, qualifiers or any round at any time.
- **F32** Export all: one workbook, one sheet per kind of data. Links appear as the word "View".
- **F33** Attendance sheet for each round.
- **F34** Participant exports: name, email, reg. no., team name, team lead name. Qualifier exports: only the lead's name, reg. no. and email.

### Certificates
- **F35** Upload an image or PDF background. Drag, drop and resize name, reg. no., team, rank or other fields, with several fonts, colours, bold, italic and underline.
- **F36** Participation certificate for everyone who clears Round 0. Winners get that and a winner's certificate, with optional rank.
- **F37** Nothing is visible until the admin releases it. Professional placeholder designs included.

### Safety actions
- **F38** Deleting a team needs a password or emailed code. It can be restored.
- **F39** Audit log of scores, winners, qualifying, roles, exports and every admin action.
- **F40** Scores and winners are tamper-evident: each record is sealed to the one before it, so a change made directly in the database shows up. A check button is in the admin panel.

---

## 5. Non-functional requirements

### Security
| # | Measure |
|---|---|
| S1 | The database and Redis have no public port. Only the backend can reach them. On Supabase, its public data API is switched off for our tables |
| S2 | Row-level security on every table, using an account that can't bypass it. If a page has a bug, the database still refuses |
| S3 | Every endpoint denies by default and checks role and ownership. An automated test calls each one as each role |
| S4 | One-time codes are created and checked only on the server, stored hashed, expire in 10 minutes and allow 5 tries. They never appear in a response, the browser or the logs |
| S5 | No keys in the frontend. Secrets are files on the server, never in code. The build fails if one is found |
| S6 | Sessions in secure, HTTP-only cookies that scripts can't read, with protection against cross-site requests |
| S7 | Rate limits by account and by IP. **Campus Wi-Fi may put thousands of students behind one IP**, so strict limits go on the account, not the IP |
| S8 | HTTPS, strict content security policy, no framing, all input checked on the server |
| S9 | Uploads checked by real content, size-limited and stored outside the web folder. Link checks only contact approved Google and GitHub hosts |
| S10 | Excel cells protected against formula injection |
| S11 | Dependencies scanned; containers run without root access |
| S12 | The local test sign-in is left out of the production build altogether |

### Speed and scale
| # | Target |
|---|---|
| P1 | 8,000 registered users, tested with a sign-in rush and a last-minutes-before-deadline rush |
| P2 | 95% of requests under 300 ms at the tested load |
| P3 | Text visible within 2.5 seconds on a mid-range phone on 4G; 3D loads afterwards |
| P4 | 60 frames a second on ordinary laptops, with automatic quality reduction on slow devices |
| P5 | Display screens update within 1 second of the last save |

### Reliability
- **R1** Continuous backup, so the database can be restored to any chosen minute, plus an encrypted daily copy kept elsewhere. While on Supabase this may need a paid option, to be checked before real registrations open. Our own encrypted daily copy runs in either case.
- **R2** Recovery is rehearsed and timed, with written steps.
- **R3** Submitting twice by accident never creates duplicates. Deadlines follow the server's clock.
- **R4** Health checks and automatic restart.

### Quality
- **U1** Usable on phones, by keyboard and by screen reader. Respects the reduced-motion setting.
- **U2** Plain language, no emoji, no filler text.

No system can honestly be promised as 100% secure or free of errors. The commitment is that each item above has a test, and that anything untested is listed.

---

## 6. Design, animation and sound

- **Look:** taken from the silver logo: near-black navy, brushed silver, angled cuts from the lettering, thin orbit rings. One set of colours and shapes across the site, admin panel, display and certificates.
- **Menu, top left:** Logo, Home, Problem Statements, Timeline, Dashboard, Register.
- **Home:** the silver 3D logo opens the page, then breaks apart and re-forms as you scroll.
- **Problem Statements:** each track has its own metal emblem, and cards tilt with real depth.
- **Timeline:** a metal path that lights up to today's date.
- **Admin and judges:** very little motion. Speed matters more there.
- **Loading:** a still of the logo shows at once and the 3D fades in over it, so there is no blank screen or jump.
- **Sound:** a quiet lead-in, then racing strings and a choir that opens up as the logo lands, then fades out for good. It is generated in the browser, so there is no large audio file and no music licence. The picture follows the music's own clock, so they stay in step.
- **Opening:** 7.4 seconds. Loose pieces fly into CENTRAL HACK 2027, which breaks up: N, T, R and both As fly over whole, the rest race in as pieces, and together they are the full logo, which is the same one-line logo on phones and computers. A Skip button goes straight to the page, and returning visitors in the same session aren't made to watch it again.
- **Mute:** a speaker symbol in the same silver, bottom right, while the opening plays. The choice is remembered.
- **Browser limit:** Chrome, Safari and others usually refuse to play sound until the visitor clicks, taps or presses a key. No website can override this. The opening starts by itself; if sound was held back, a tap while it plays starts it again with music.
- The animation file with sound is a **new** file. The current silver file stays unchanged.

---

## 7. Build order

Each phase ends with something you can open, and its tests passing.

| Phase | What you get | Covers |
|---|---|---|
| 1 | Folders, database with security rules, sign-in, profile, roles | F1-F4, S1-S8, S12 |
| 2 | Design, silver animation with sound, Home, Problem Statements, Timeline, FAQ | F10, F14, F15, section 6 |
| 3 | Teams, dashboard, Round 0 submission, templates | F5-F9, F11, F12, F16, F17 |
| 4 | Admin panel, qualifying, results, password and emailed codes, audit log | F13, F18-F20, F26, F38-F41 |
| 5 | Panels, drag and drop, judging, freezing, live display | F21-F25, F27-F30 |
| 6 | Excel exports, certificate designer and release | F31-F37, S10 |
| 7 | Load, security and recovery tests, guides, deployment files | S9, S11, P1-P5, R1-R4, U1 |

## 8. Known limits on this Mac

- Ports 3000 and 3100 are in use by another project of yours (monitoring containers), so this site runs on **http://localhost:3300**.
- The load test here shows whether the design holds up. Only a test on the real server shows what that server can carry.
