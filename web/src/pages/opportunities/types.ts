// Shapes of GET /api/opportunities and the plain-language copy for the Opportunities screens (docs/PLATFORMS.md).
import type { Tone } from '@/components/ui'

export type Mode = 'feed' | 'api' | 'assisted' | 'tracker'
export type Status = 'found' | 'qualified' | 'skipped' | 'drafting' | 'proposal_pending' | 'approved' | 'sent'
  | 'conversation' | 'won' | 'lost' | 'archived'

export interface HistoryEntry { at: number; status: string; note?: string }
export interface ThreadMsg { id?: string; from: string; text: string; at?: number }
export interface Opp {
  id: string; platform: string; ext?: string; title: string; client?: string; url?: string; description?: string
  tags?: string[]; budget?: string; posted?: string; status: Status; found_at?: number
  score?: number; why?: string; red_flags?: string[]
  proposal?: string; price?: string; amount?: number; days?: number; questions?: string[]; risks?: string[]; ask?: string
  thread?: ThreadMsg[]; reply_draft?: string; reply_ask?: string; reply_approved?: string
  project?: string; notes?: string; drafted_at?: number; history?: HistoryEntry[]
  /** The send attempt for `ask` — "uncertain" when an API bid may or may not have gone out. */
  ask_execution?: string
  reply_execution?: string
  /** Freelancer.com sync: last read, the project thread, an award (and its "start the project?" approval). */
  fl_synced_at?: number; fl_thread?: string; awarded?: string; award_ask?: string; lost_reason?: string
}
export interface Profile {
  enabled: boolean; headline: string; skills: string[]; keywords: string[]; exclude: string[]; rate: string
  sources: string[]; hunter: string; min_score: number; daily_proposals: number; every_hours: number
  freelancer_entry: string; freelancer_auto: boolean; portfolio: string
  upwork_mcp_url: string; upwork_entry: string; upwork_auto: boolean
  contra_mcp_url: string; contra_entry: string; contra_auto: boolean; ai_label: string
}
export interface PlatformInfo { label: string; mode: Mode; url: string }
/** An official MCP connector (Upwork, Contra): "api" mode once both its URL and Vault entry are set. */
export interface ConnectorInfo {
  label: string; ready: boolean; url: string; entry: string; default_url: string; needs_label: boolean; notes: string[]
}
export type ConnectorId = 'upwork' | 'contra'
/** POST {action:"test_connector"} — initialize + tools/list only, no tool is called. */
export interface ConnectorTest {
  platform: string; ok: boolean; error?: string; waiting?: string
  tools?: string[]; matched?: Record<string, string>; missing?: string[]; server?: Record<string, string>; protocol?: string
}
export interface OppData {
  profile: Profile; items: Opp[]; counts: Record<string, number>; drafted_today: number
  hunter: { id: string; name: string } | null; platforms: Record<string, PlatformInfo>
  connectors?: Partial<Record<ConnectorId, ConnectorInfo>>
}
export interface HuntResult { new: number; scored: number; errors: Record<string, string> }
export interface WonResult { opportunity: Opp; project: string; ask: string; questions?: string[]; platform?: string }

export const MODE_LABEL: Record<Mode, string> = { feed: 'Feed', api: 'API', assisted: 'Assisted', tracker: 'Tracker' }
export const MODE_TONE: Record<Mode, Tone> = { feed: 'info', api: 'accent', assisted: 'neutral', tracker: 'warn' }
export const MODE_ORDER: Mode[] = ['feed', 'api', 'assisted', 'tracker']
export const MODE_GROUP: Record<Mode, { title: string; note: string }> = {
  feed: { title: 'Feeds — read-only', note: 'Hunts read the official public feed. Every lead keeps its original link and names the source; nothing is re-published.' },
  api: { title: 'Official API', note: 'Hunts search through the official API. Every bid is a draft you approve in the Inbox before it is sent.' },
  assisted: { title: 'Assisted — you paste, you send', note: 'No usable API: hunts never visit these. Paste leads with “Add a lead”; teammates draft, you copy and send it on the platform.' },
  tracker: { title: 'Tracker only — no AI', note: 'These platforms forbid outside AI on the work. Foundry only tracks applications and status here — no drafting, ever.' },
}

/** What Foundry does on each platform and the rule it keeps — one line each (docs/PLATFORMS.md). */
export const PLATFORM_RULES: Record<string, { does: string; rule: string }> = {
  remoteok: { does: 'Reads the public job feed', rule: 'Link back to the job and name RemoteOK.' },
  remotive: { does: 'Reads the public job feed', rule: 'Jobs arrive with a 24h delay; keep attribution; never resubmit them to other boards.' },
  himalayas: { does: 'Reads the public job feed', rule: 'Keep the application link unchanged; keep attribution; drop expired jobs.' },
  hn: { does: 'Reads the monthly “Who is hiring” thread', rule: 'Link to the original HN comment.' },
  freelancer: { does: 'Searches projects via the official API; sends a bid only after you approve it', rule: 'Personal use with per-bid approval (ToS §33) — ask Freelancer for permission before heavier use.' },
  upwork: { does: 'With the official MCP connector: searches jobs and sends a proposal (draft → confirm) only after you approve it. Without it: drafts for you to send', rule: 'No scraping or proposal spam; agent output is labelled; Connects are charged for agent actions too; contracts and payments stay on Upwork.' },
  contra: { does: 'With the official MCP connector: searches jobs and sends a proposal (prepare → confirm) only after you approve it. Without it: drafts for you to send', rule: 'Every write is prepare-and-confirm; invoices and payments stay on Contra.' },
  fiverr: { does: 'Drafts gig copy and buyer replies for you to send', rule: 'No public API; generic or unedited AI output fails Fiverr’s quality bar — edit before sending.' },
  peopleperhour: { does: 'Drafts proposals for you to send', rule: 'No public API; proposals cost credits — send only the ones worth it.' },
  manual: { does: 'Drafts for leads you paste in', rule: 'You send everything yourself, wherever the lead came from.' },
  handshake_ai: { does: 'Tracks applications and status only', rule: 'External AI tools are strictly prohibited for task work.' },
  outlier: { does: 'Tracks applications and status only', rule: 'No third-party tools or automation; external AI use is detected.' },
  mercor: { does: 'Tracks applications and status only', rule: 'Only grammar help is allowed; AI-produced submissions are flagged.' },
  dataannotation: { does: 'Tracks applications and status only', rule: 'No public AI policy found — treated as prohibited.' },
  alignerr: { does: 'Tracks applications and status only', rule: 'No public AI policy found — treated as prohibited.' },
}

export const STATUS_LABEL: Record<Status, string> = {
  found: 'Found', qualified: 'Qualified', skipped: 'Skipped', drafting: 'Drafting', proposal_pending: 'Waiting for approval',
  approved: 'Approved — send it', sent: 'Sent', conversation: 'In conversation', won: 'Won', lost: 'Lost', archived: 'Archived',
}
export const STATUS_TONE: Record<Status, Tone> = {
  found: 'neutral', qualified: 'info', skipped: 'neutral', drafting: 'info', proposal_pending: 'warn', approved: 'accent',
  sent: 'info', conversation: 'accent', won: 'ok', lost: 'bad', archived: 'neutral',
}

export type StageId = 'found' | 'qualified' | 'proposal' | 'sent' | 'conversation' | 'won' | 'closed'
export const STAGES: { id: StageId; label: string; statuses: Status[]; hint: string }[] = [
  { id: 'found', label: 'Found', statuses: ['found'], hint: 'New leads, not scored yet' },
  { id: 'qualified', label: 'Qualified', statuses: ['qualified'], hint: 'A good fit — ready for a proposal' },
  { id: 'proposal', label: 'Proposal', statuses: ['drafting', 'proposal_pending', 'approved'], hint: 'Drafting, waiting for you, or ready to send' },
  { id: 'sent', label: 'Sent', statuses: ['sent'], hint: 'Waiting for the client' },
  { id: 'conversation', label: 'Conversation', statuses: ['conversation'], hint: 'Talking with the client' },
  { id: 'won', label: 'Won', statuses: ['won'], hint: 'Became a project' },
  { id: 'closed', label: 'Lost / skipped', statuses: ['lost', 'skipped', 'archived'], hint: 'Closed or not a fit' },
]

export const modeOf = (d: OppData | undefined, platform: string): Mode => d?.platforms[platform]?.mode ?? 'assisted'
export const labelOf = (d: OppData | undefined, platform: string): string => d?.platforms[platform]?.label ?? platform

/** Where the client reply stands, from the history notes the server writes. */
export type ReplyState = 'none' | 'pending' | 'approved' | 'rejected' | 'sent'
export function replyState(o: Opp): ReplyState {
  if (!o.reply_draft) return 'none'
  const h = o.history ?? []
  const last = (prefix: string) => { for (let i = h.length - 1; i >= 0; i--) if ((h[i].note ?? '').startsWith(prefix)) return i; return -1 }
  const marks: [ReplyState, number][] = [
    ['pending', last('reply drafted')], ['approved', last('reply approved')],
    ['rejected', last('client_reply rejected')], ['sent', last('reply sent')],
  ]
  marks.sort((a, b) => b[1] - a[1])
  return marks[0][1] < 0 ? 'pending' : marks[0][0]
}
