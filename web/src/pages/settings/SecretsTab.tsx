// Secrets (owner): status of configured credential references, and replacing a value. Values are never shown.
// This tab is unmounted when you leave it, so anything typed here is cleared.
import { useMutation, useQuery } from '@tanstack/react-query'
import { KeyRound, Lock, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { api } from '@/lib/api'
import { Badge, Button, Card, CardHeader, cx, Empty, Field, Input, Select, Spinner } from '@/components/ui'
import { ResultLine, type Result } from './bits'

interface Secrets { backend: 'keychain' | 'env' | string; encrypted_at_rest: boolean; namespace?: string; entries: { name: string; status: string }[] }

export default function SecretsTab() {
  // Reading the store may trigger a Keychain prompt, so it only runs when asked (as in the old console).
  const q = useQuery({ queryKey: ['secrets'], queryFn: () => api.get<Secrets>('/api/secrets'), enabled: false, retry: false })
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const [result, setResult] = useState<Result>(null)
  const save = useMutation({
    mutationFn: () => api.post<{ restart_required?: boolean }>('/api/secrets', { name, secret: value }),
    onMutate: () => setResult({ tone: 'neutral', text: 'Saving…' }),
    onSuccess: r => setResult({
      tone: 'ok', text: r.restart_required
        ? 'Saved. Restart James before checking the connection. Running clients may still use the old value; saving does not revoke it at the provider.'
        : 'Saved to the store. The connection itself has not been checked.',
    }),
    onError: () => setResult({ tone: 'bad', text: 'Save could not be confirmed. Check the store status before retrying; the value has been cleared.' }),
    onSettled: () => setValue(''),
  })
  const d = q.data
  const entries = d?.entries ?? []
  return (
    <Card>
      <CardHeader icon={<Lock />} title="Credential storage" sub="Owner only. No stored value is ever displayed."
        action={<Button size="sm" icon={<RefreshCw className={cx('size-3.5', q.isFetching && 'animate-spin')} />} disabled={q.isFetching} onClick={() => q.refetch()}>
          {d ? 'Check again' : 'Check status'}
        </Button>} />
      <div className="space-y-5 border-t border-line px-5 py-4">
        {q.isFetching && !d ? <div className="flex items-center gap-2 text-[13px] text-muted"><Spinner /> Checking credential storage… macOS Keychain may ask for permission.</div>
          : q.isError ? <p className="text-[13px] text-bad">Status could not be checked. Check you are the owner and the store is unlocked, then try again.</p>
          : !d ? <p className="text-[13px] text-muted">Not checked yet. Checking reads the store only when you click.</p>
          : <>
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={d.encrypted_at_rest ? 'info' : 'warn'}>{d.backend === 'keychain' ? 'macOS Keychain' : 'Environment / .env'}</Badge>
                <span className="font-mono text-xs break-all text-muted">{d.namespace || 'Default environment'}</span>
              </div>
              <p className="text-[13px] text-muted">{d.encrypted_at_rest
                ? 'Native storage protects values at rest; it does not isolate agents running as the same OS user.'
                : 'Environment mode stores .env values in plain text (file mode 0600). Keep the file and its backups private.'}</p>
            </div>
            {entries.length ? (
              <ul className="divide-y divide-line rounded-lg border border-line">
                {entries.map(e => (
                  <li key={e.name} className="flex items-center gap-3 px-3.5 py-2.5">
                    <KeyRound className="size-3.5 shrink-0 text-faint" />
                    <span className="min-w-0 flex-1 font-mono text-[12.5px] break-all">{e.name}</span>
                    <Badge dot tone={e.status === 'configured' ? 'ok' : e.status === 'unavailable' ? 'bad' : 'warn'}>{e.status}</Badge>
                  </li>
                ))}
              </ul>
            ) : <Empty icon={<KeyRound />} title="No credential references configured" />}
            <p className="text-xs text-muted">“Configured” means a value is stored — not that the connection works.</p>
          </>}

        <form className="space-y-4 border-t border-line pt-4" autoComplete="off"
          onSubmit={e => { e.preventDefault(); if (name && value) save.mutate() }}>
          <Field label="Credential" hint={!d ? 'Check status first to load the list.' : undefined}>
            <Select value={name} onChange={e => setName(e.target.value)} disabled={!entries.length || save.isPending} className="font-mono sm:max-w-sm">
              <option value="">Choose a credential…</option>
              {entries.map(e => <option key={e.name} value={e.name}>{e.name}</option>)}
            </Select>
          </Field>
          <Field label="New value" hint="Replaces the stored value. It is never shown after saving.">
            <Input type="password" autoComplete="new-password" spellCheck={false} value={value} onChange={e => setValue(e.target.value)}
              disabled={!entries.length || save.isPending} placeholder="Paste the replacement value" className="sm:max-w-sm" />
          </Field>
          <Button type="submit" variant="primary" icon={<Lock className="size-4" />} loading={save.isPending} disabled={!name || !value}>Save credential</Button>
          <ResultLine result={result} />
        </form>
        <p className="text-xs text-muted">
          No reveal, delete or automatic migration here. Pick the backend and a stable namespace in config.yaml while James is stopped.
          GitHub never backs up secret values — re-enter them separately when recovering.
        </p>
      </div>
    </Card>
  )
}
