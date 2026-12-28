import { useState } from 'react'
import { api, useAction } from './api'
import { Button, Notice } from './ui'

/** Something that cannot simply be clicked: it needs the correction password, or a code emailed for just that. */
export function Guarded({ label, ask, yes, kind, act: run }: { label: string; ask: string; yes: string; kind: 'delete' | 'round'; act: (secret: { password: string; code: string }) => Promise<unknown> }) {
  const act = useAction(), [open, setOpen] = useState(false), [password, setPassword] = useState(''), [code, setCode] = useState(''), [sent, setSent] = useState(false)
  if (!open) return <Button quiet onClick={() => setOpen(true)}>{label}</Button>
  return (
    <div className="correct">
      <p>{ask}</p>
      <div className="filters"><label>Correction password<input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <label>Or an emailed code<input inputMode="numeric" autoComplete="off" maxLength={8} value={code} onChange={(e) => setCode(e.target.value.trim())} /></label>
        <Button quiet busy={act.busy} onClick={async () => { if (await act.run(() => api('/admin/password/code', 'POST', { for: kind }))) setSent(true) }}>Email a code</Button></div>
      {sent && <Notice kind="good">A code was sent to the recovery email. It works for 10 minutes.</Notice>}
      {act.error && <Notice kind="error">{act.error}</Notice>}
      <Button busy={act.busy} disabled={!password && !code} onClick={() => act.run(() => run({ password, code }))}>{yes}</Button> <Button quiet onClick={() => setOpen(false)}>Cancel</Button>
    </div>
  )
}
