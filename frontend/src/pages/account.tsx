import { useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Navigate, useNavigate, useSearchParams } from 'react-router'
import { api, queries, useAction, useMe } from '../api'
import { Button, Notice, Page } from '../ui'

const problems: Record<string, string> = {
  not_vit: 'That is not a VIT account. Sign in with your address ending in @vitstudent.ac.in.',
  staff_not_added: 'This staff account has not been added yet. Ask an admin to add it, then sign in again.',
  blocked: 'This account has been blocked. Contact the organisers.',
  account_mismatch: 'This email is linked to a different Google account. Contact the organisers.',
}
const inside = (next: string | null) => (next && /^\/([a-z0-9-]+(\/[a-z0-9-]+)*)?$/.test(next) ? next : '/dashboard')

export function SignIn() {
  const [q] = useSearchParams(), me = useMe()
  const next = inside(q.get('next')), problem = q.get('problem')
  const options = useQuery({ queryKey: ['options'], queryFn: () => api<{ google: boolean; test: boolean }>('/auth/options') })
  if (me.data) return <Navigate to={next} replace />
  return (
    <Page title="Sign in">
      {problem && <Notice kind="error">{problems[problem] ?? 'Google sign-in did not finish. Try again.'}</Notice>}
      <p>Participants use their <strong>@vitstudent.ac.in</strong> Google account. Judges and organisers use the VIT account an admin has added.</p>
      {options.error && <Notice kind="error">{options.error.message}</Notice>}
      {options.data?.google && <a className="button" href={`/api/auth/google?next=${encodeURIComponent(next)}`}>Continue with Google</a>}
      {options.data && !options.data.google && <Notice>Google sign-in has not been set up on this server yet.</Notice>}
      {import.meta.env.MODE === 'localtest' && options.data?.test && <TestSignIn next={next} />}
    </Page>
  )
}

/** Left out of the real build by the check above, along with its endpoint on the server. */
function TestSignIn({ next }: { next: string }) {
  const act = useAction(), go = useNavigate()
  const [email, setEmail] = useState('student.test@vitstudent.ac.in')
  const enter = async (e: FormEvent) => {
    e.preventDefault()
    if (await act.run(() => api('/auth/test', 'POST', { email, name: email.split('.')[0].replace(/^./, (c) => c.toUpperCase()) + ' Test' }))) { await queries.invalidateQueries({ queryKey: ['me'] }); go(next) }
  }
  return (
    <form className="panel" onSubmit={enter}>
      <h2>Test accounts</h2>
      <p className="dim">Only on this computer. Any name ending in .test works.</p>
      <label>Account<input list="people" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
      <datalist id="people">{['student.test@vitstudent.ac.in', 'friend.test@vitstudent.ac.in', 'admin.test@vit.ac.in', 'judge.test@vit.ac.in', 'display.test@vit.ac.in'].map((p) => <option key={p} value={p} />)}</datalist>
      {act.error && <Notice kind="error">{act.error}</Notice>}
      <Button type="submit" busy={act.busy}>Sign in as this person</Button>
    </form>
  )
}

export function Register() {
  const me = useMe().data!, act = useAction(), go = useNavigate()
  const [reg, setReg] = useState(me.reg_no ?? me.suggested_reg_no)
  const [name, setName] = useState(me.name.toUpperCase()), [gender, setGender] = useState(me.gender ?? ''), [phone, setPhone] = useState(me.phone ?? '')
  const good = /^\d{2}[A-Z]{3}\d{4}$/.test(reg), locked = me.profile_locked && !!me.reg_no, tidy = phone.replace(/[ ().-]/g, ''), reach = /^(\+91|91|0)?[6-9]\d{9}$/.test(tidy)
  const called = /^[A-Z][A-Z .'’-]+$/.test(name.trim()), done = locked && !!me.phone
  // What is wrong shows only once there is something wrong: when a field is full, or left half filled.
  const [left, setLeft] = useState<Record<string, boolean>>({}), leave = (k: string) => () => setLeft((x) => ({ ...x, [k]: true }))
  const badName = !called && name.trim().length > (left.name ? 0 : 1), badReg = !good && (reg.length === 9 || (!!left.reg && !!reg)), badPhone = !reach && (tidy.length >= 10 || (!!left.phone && !!tidy))
  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (await act.run(() => api('/me/profile', 'PUT', { name: locked && me.name ? undefined : name, gender, reg_no: reg, phone }))) { await queries.invalidateQueries({ queryKey: ['me'] }); go('/dashboard') }
  }
  return (
    <Page title={me.reg_no ? 'Your details' : 'Register'}>
      {locked ? <Notice>Round 0 has opened, so your details can no longer be changed here. Ask an admin if something is wrong.</Notice>
        : <p>These appear on your team, your certificates and the organisers' lists. You can correct them until Round 0 opens. After that only an admin can.</p>}
      {me.reg_no && !me.phone && <Notice>Add your mobile number to go on.</Notice>}
      <form className="panel" onSubmit={save}>
        <dl><dt>Email</dt><dd>{me.email}</dd></dl>
        <label>Full name
          <input name="name" value={name} onChange={(e) => setName(e.target.value.toUpperCase().slice(0, 80))} autoComplete="name" autoCapitalize="characters" spellCheck={false} required disabled={locked && !!me.name} onBlur={leave('name')} aria-describedby="name-help" aria-invalid={badName} />
        </label>
        {badName && <p id="name-help" className="bad">Use only the letters A to Z in your name.</p>}
        <label>Registration number
          <input value={reg} onChange={(e) => setReg(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 9))} placeholder="24BCE1234" autoComplete="off" autoCapitalize="characters" spellCheck={false} required disabled={locked} onBlur={leave('reg')} aria-describedby="reg-help" aria-invalid={badReg} />
        </label>
        {badReg && <p id="reg-help" className="bad">Enter it like 24BCE1234.</p>}
        <fieldset disabled={locked}><legend>Gender</legend>
          <div className="choices">{[['woman', 'Woman'], ['man', 'Man'], ['other', 'Other']].map(([v, l]) => <label key={v}><input type="radio" name="gender" value={v} checked={gender === v} onChange={() => setGender(v)} required />{l}</label>)}</div>
        </fieldset>
        <label>Mobile number
          <input name="phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value.replace(/[^\d+ ().-]/g, '').slice(0, 20))} placeholder="98765 43210" autoComplete="tel" required disabled={done} onBlur={leave('phone')} aria-describedby="phone-help" aria-invalid={badPhone} />
        </label>
        {badPhone && <p id="phone-help" className="bad">Enter an Indian mobile number: 10 digits starting with 6, 7, 8 or 9.</p>}
        {act.error && <Notice kind="error">{act.error}</Notice>}
        {!done && <Button type="submit" busy={act.busy} disabled={!good || !gender || !reach || (!called && !(locked && me.name))}>Save</Button>}
      </form>
    </Page>
  )
}
