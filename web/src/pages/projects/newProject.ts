// Model for the New project wizard: brief fields, draft storage, brief.md parsing and the /api/project/draft payload.

/** Mirrors BRIEF_FIELDS in james_monitoring/project_setup.py (key, heading used in brief.md, required). */
export interface BriefField { key: BriefKey; heading: string; label: string; required?: boolean; hint?: string; example: string; rows: number }
export type BriefKey = 'outcome' | 'why' | 'scope' | 'deliverables' | 'deadlines' | 'inputs' | 'access' | 'rules' | 'stakeholders' | 'constraints'

export const BRIEF_FIELDS: BriefField[] = [
  { key: 'outcome', heading: 'Outcome', label: 'Outcome', required: true, rows: 3,
    hint: 'What is true when this project is finished.',
    example: 'A public landing page for the beta that collects sign-ups.' },
  { key: 'deliverables', heading: 'Deliverables', label: 'Deliverables', required: true, rows: 4,
    hint: "One per line: what, format, where it goes, how we'll know it's done.",
    example: 'Landing page — Next.js site — deployed on Vercel — the live URL loads and the form saves emails' },
  { key: 'why', heading: 'Why', label: 'Why', rows: 2,
    example: 'We need 200 beta users before the March launch.' },
  { key: 'scope', heading: 'Scope', label: 'Scope', rows: 2,
    example: 'In: landing page, sign-up form. Out: the app itself, paid ads.' },
  { key: 'deadlines', heading: 'Deadlines', label: 'Deadlines', rows: 2,
    example: 'First version by 15 Jan; final by 1 Feb.' },
  { key: 'inputs', heading: 'Inputs', label: 'Inputs', rows: 2, hint: 'Links, files and notes the team should start from.',
    example: 'Brand guide in docs/brand.md; copy draft in the shared folder.' },
  { key: 'access', heading: 'Accounts & access', label: 'Accounts & access', rows: 2,
    hint: 'Which accounts the team may use. Credentials go in the Vault, never here.',
    example: "Vercel team 'acme' — the token is in the Vault as VERCEL_TOKEN." },
  { key: 'rules', heading: 'Rules', label: 'Rules', rows: 2, hint: 'Saved as the project rules every teammate follows.',
    example: 'No new dependencies without asking. Every change goes through a pull request.' },
  { key: 'stakeholders', heading: 'Stakeholders', label: 'Stakeholders', rows: 2,
    example: 'Priya (marketing) reviews the copy; I approve the launch.' },
  { key: 'constraints', heading: 'Constraints', label: 'Constraints', rows: 2,
    example: 'Free tiers only; the form must work without JavaScript.' },
]

export type Brief = { name: string } & Record<BriefKey, string>
export const emptyBrief = (): Brief => ({
  name: '', outcome: '', why: '', scope: '', deliverables: '', deadlines: '', inputs: '', access: '', rules: '', stakeholders: '', constraints: '',
})

/** Every project has a git repo: Foundry keeps .foundry/ (brief, plan, tasks) in it. */
export type RepoMode = 'create' | 'existing'
export interface RepoChoice { mode: RepoMode; name: string; url: string }

/** Studio skills (james_monitoring/studio.py SKILLS). Others are dropped when the hire is made. */
export const SKILLS: Record<string, string> = {
  code: 'Code (branches and PRs)', docs: 'Documents and specs', research: 'Research', writing: 'Writing and copy',
  planning: 'Planning', data: 'Data analysis', social: 'Social media drafts', email: 'Email drafts',
}

export interface HireDraft { key: string; name: string; role: string; mission: string; responsibilities: string; skills: string[] }
export interface RoleDraft { uid: string; role: string; why: string; member: string; hire: HireDraft | null }

export interface WizardDraft {
  v: 1; id?: string; step: number
  brief: Brief; repo: RepoChoice
  roles: RoleDraft[]; lead: string
  questions: string[]; proposedBy?: { model: string; planner: string }
  /** Extra guidance for the team planner ("keep it to 2 people"). */
  instructions?: string
  /** Which path the owner picked on the Team step. */
  teamPath?: 'ai' | 'manual'
}
export const emptyDraft = (id?: string): WizardDraft => ({
  v: 1, id, step: 0, brief: emptyBrief(), repo: { mode: 'create', name: '', url: '' }, roles: [], lead: '', questions: [], instructions: '',
})

/* ---------- storage ---------- */
export const STORE_KEY = 'jm:new-project'
export function loadStored(): WizardDraft | null {
  try {
    const raw = window.localStorage.getItem(STORE_KEY)
    if (!raw) return null
    const d = JSON.parse(raw) as WizardDraft
    if (!d || d.v !== 1 || typeof d.brief !== 'object') return null
    const repo = { ...emptyDraft().repo, ...d.repo }
    if (repo.mode !== 'create' && repo.mode !== 'existing') repo.mode = 'create'   // old drafts could say 'none'
    return { ...emptyDraft(d.id), ...d, brief: { ...emptyBrief(), ...d.brief }, repo }
  } catch { return null }
}
export function saveStored(d: WizardDraft) { try { window.localStorage.setItem(STORE_KEY, JSON.stringify(d)) } catch { /* private mode */ } }
export function clearStored() { try { window.localStorage.removeItem(STORE_KEY) } catch { /* private mode */ } }

/** Anything worth warning about before throwing the draft away? */
export function hasContent(d: WizardDraft): boolean {
  return !!(d.brief.name.trim() || BRIEF_FIELDS.some(f => d.brief[f.key].trim()) || d.roles.length || d.repo.url.trim())
}

/* ---------- helpers ---------- */
let uidN = 0
export const uid = () => `r${Date.now().toString(36)}${(uidN++).toString(36)}`
export const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
export function nextHireKey(roles: RoleDraft[]): string {
  const used = new Set(roles.map(r => r.hire?.key).filter(Boolean))
  let i = 1
  while (used.has(`h${i}`)) i++
  return `h${i}`
}
export const blankHire = (roles: RoleDraft[], role = ''): HireDraft =>
  ({ key: nextHireKey(roles), name: '', role, mission: '', responsibilities: '', skills: [] })

export const REPO_URL_RE = /^(https:\/\/|git@|ssh:\/\/)[\w.@:/~+-]+?(\.git)?\/?$/

/* ---------- validation per step ---------- */
export function briefProblems(b: Brief): string[] {
  const out: string[] = []
  if (!b.name.trim()) out.push('a name')
  for (const f of BRIEF_FIELDS) if (f.required && !b[f.key].trim()) out.push(f.label)
  return out
}
export function repoProblem(r: RepoChoice): string {
  if (r.mode !== 'create' && r.mode !== 'existing') return 'Choose a repository.'
  if (r.mode === 'existing') {
    if (!r.url.trim()) return 'Paste the repository URL.'
    if (!REPO_URL_RE.test(r.url.trim())) return 'Use an https:// or git@ repository URL.'
  }
  if (r.mode === 'create' && r.name.trim() && !/^[A-Za-z0-9._-]+$/.test(r.name.trim())) return 'Use letters, numbers, dots, dashes or underscores.'
  return ''
}
export function teamProblem(roles: RoleDraft[]): string {
  if (!roles.length) return 'Add at least one teammate or new hire.'
  for (const r of roles) {
    if (r.hire && (!r.hire.name.trim() || !r.hire.role.trim())) return 'Each new hire needs a name and a role.'
    if (!r.hire && !r.member) return `Pick someone for “${r.role || 'the role'}”, or remove it.`
  }
  return ''
}

/* ---------- payloads ---------- */
const lines = (s: string) => s.split('\n').map(x => x.replace(/^[-*•]\s*/, '').trim()).filter(Boolean)

export function briefPayload(b: Brief): Brief {
  const out = { ...b, name: b.name.trim() }
  for (const f of BRIEF_FIELDS) out[f.key] = b[f.key].trim()
  return out
}
export function repoPayload(r: RepoChoice, projectName: string) {
  if (r.mode === 'existing') return { mode: r.mode, url: r.url.trim() }
  return { mode: 'create' as const, name: r.name.trim() || slugify(projectName) }
}
/** Normalise a repo choice that came from the server or an old draft (mode 'none' is gone). */
export function repoFrom(x: { mode?: string; name?: string; url?: string } | undefined): RepoChoice {
  if (x?.mode === 'existing') return { mode: 'existing', name: '', url: x.url ?? '' }
  return { mode: 'create', name: x?.name ?? '', url: '' }
}
export function teamPayload(roles: RoleDraft[], lead: string) {
  const members = [...new Set(roles.filter(r => !r.hire && r.member).map(r => r.member))]
  const hires = roles.filter(r => r.hire).map(r => {
    const h = r.hire!
    return { key: h.key, name: h.name.trim(), role: h.role.trim(), mission: h.mission.trim(),
      responsibilities: lines(h.responsibilities), skills: h.skills }
  })
  const valid = new Set([...members, ...hires.map(h => h.key)])
  return { members, hires, lead: valid.has(lead) ? lead : '' }
}

/** Studio template (GET /api/studio/templates) → a new-hire draft. */
export interface StudioTemplate { id: string; role: string; mission?: string; responsibilities?: string[]; skills?: string[] }
export const hireFromTemplate = (roles: RoleDraft[], t: StudioTemplate): HireDraft => ({
  key: nextHireKey(roles), name: '', role: t.role, mission: t.mission ?? '',
  responsibilities: (t.responsibilities ?? []).join('\n'), skills: (t.skills ?? []).filter(s => s in SKILLS),
})
export const splitLines = (s: string) => lines(s)

/* ---------- AI proposal → roles ---------- */
export interface Proposal {
  lead: string; questions: string[]; model: string; planner: string
  roles: { role: string; why: string; member: string; hire: null | { key: string; name: string; role: string; mission: string; responsibilities: string[]; skills: string[] } }[]
}
export function rolesFromProposal(p: Proposal): RoleDraft[] {
  return p.roles.map(r => ({
    uid: uid(), role: r.role, why: r.why, member: r.hire ? '' : r.member,
    hire: r.hire ? { key: r.hire.key, name: r.hire.name, role: r.hire.role, mission: r.hire.mission,
      responsibilities: (r.hire.responsibilities ?? []).join('\n'), skills: r.hire.skills ?? [] } : null,
  }))
}

/* ---------- brief.md → fields (render_brief in project_setup.py) ---------- */
export function parseBriefDoc(text: string): Partial<Brief> {
  const byHeading = new Map(BRIEF_FIELDS.map(f => [f.heading.toLowerCase(), f.key]))
  const out: Partial<Brief> = {}
  let key: BriefKey | null = null
  let buf: string[] = []
  const flush = () => { if (key) out[key] = buf.join('\n').trim(); buf = [] }
  for (const line of text.split('\n')) {
    const h = /^##\s+(.+?)\s*$/.exec(line)
    if (h) { flush(); key = byHeading.get(h[1].toLowerCase()) ?? null; continue }
    const t = /^#\s+(.+?)\s+—\s+brief\s*$/.exec(line)
    if (t && !out.name) { out.name = t[1]; continue }
    if (key) buf.push(line)
  }
  flush()
  return out
}

/** Repo choice and new hires live only in the pending "Start project" request — recover what its text says. */
export function parseAskDetails(details: string, roles: RoleDraft[]): { repo?: RepoChoice; hires: RoleDraft[]; lead?: string } {
  const out: { repo?: RepoChoice; hires: RoleDraft[]; lead?: string } = { hires: [] }
  const repo = /^Repository:\s*(.+)$/m.exec(details)?.[1]?.trim()
  if (repo) {
    if (repo === 'no repository') out.repo = { mode: 'create', name: '', url: '' }
    else if (repo.startsWith('clone ')) out.repo = { mode: 'existing', name: '', url: repo.slice(6).trim() }
    else if (repo.startsWith('create a private GitHub repo')) out.repo = { mode: 'create', url: '', name: repo.replace('create a private GitHub repo', '').trim() }
  }
  const team = /^Team:\s*(.+)$/m.exec(details)?.[1] ?? ''
  const all = [...roles]
  for (const m of team.matchAll(/([^,]+?)\s+\(new:\s*([^)]+)\)/g)) {
    const hire = blankHire(all, m[2].trim())
    hire.name = m[1].trim()
    const r: RoleDraft = { uid: uid(), role: hire.role, why: '', member: '', hire }
    all.push(r)
    out.hires.push(r)
  }
  const lead = /^Lead:\s*(.+)$/m.exec(details)?.[1]?.trim()
  if (lead && lead !== '-') out.lead = lead
  return out
}
