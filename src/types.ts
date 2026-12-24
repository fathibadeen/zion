export interface OrganizationInfo {
  id: string;
  name: string;
  slug: string;
  status: string;
  business_type?: string | null;
  plan?: string | null;
  created_at?: string;
  role?: string;
  membership_status?: string;
}

export interface MeResponse {
  user: {
    id: string;
    auth_user_id: string;
    email: string | null;
    full_name: string | null;
    avatar_url: string | null;
    locale: string | null;
  };
  organizations: OrganizationInfo[];
}

export interface AgentStats {
  total_calls: number;
  active_calls: number;
  transferred: number;
  completed: number;
  total_duration: number;
}

export interface Agent {
  id: string;
  organization_id: string;
  name: string;
  description: string | null;
  system_prompt: string | null;
  personality: string | null;
  dialect: string;
  language: string;
  voice_provider: string;
  voice_id: string;
  greeting: string | null;
  business_type: string | null;
  status: string;
  temperature?: number | null;
  max_tokens?: number | null;
  transfer_strategy?: string | null;
  working_hours?: WorkingHours | null;
  after_hours_behavior?: AfterHoursBehavior | null;
  escalation_rules?: EscalationRule[] | null;
  created_at: string;
  updated_at?: string;
  stats?: AgentStats;
}

export interface WorkingHours {
  enabled: boolean;
  timezone: string;
  days: Record<string, { start: string; end: string }[]>;
}

export interface AfterHoursBehavior {
  mode: 'normal' | 'message' | 'transfer' | 'voicemail';
  message?: string;
  transfer_to?: string | null;
}

export interface EscalationRule {
  id?: string;
  enabled?: boolean;
  type: 'keyword' | 'intent' | 'repeated_failures';
  keywords?: string[];
  intents?: string[];
  after_failures?: number;
  action: 'transfer' | 'message';
  message?: string;
  destination?: string | null;
}

export interface CallRow {
  id: string;
  organization_id: string;
  agent_id: string | null;
  agent_name?: string;
  provider_call_id: string | null;
  session_id: string | null;
  caller_number: string | null;
  destination_number: string | null;
  direction: string;
  source: string;
  status: string;
  started_at: string;
  answered_at?: string | null;
  ended_at?: string | null;
  duration_seconds: number;
  outcome: string | null;
  hangup_cause?: string | null;
  transferred_to?: string | null;
  barge_in_count?: number;
  turn_count?: number;
}

export interface TranscriptRow {
  id: string;
  call_id: string;
  speaker: string;
  content: string;
  confidence?: number | null;
  starts_at?: number | null;
  stt_provider?: string | null;
  created_at: string;
}

export interface CallEventRow {
  id: string;
  call_id: string;
  event_type: string;
  sequence?: number;
  payload: Record<string, unknown> | null;
  created_at: string;
}

export interface RecordingRow {
  id: string;
  call_id: string;
  storage_path: string | null;
  format: string;
  sample_rate: number;
  duration_seconds: number | null;
  file_size_bytes: number | null;
  waveform?: number[] | null;
  bucket?: string | null;
}

export interface UsageRow {
  id: string;
  organization_id: string;
  call_id: string | null;
  provider: string;
  usage_type: string;
  quantity: number;
  unit: string;
  estimated_cost: number;
  created_at: string;
}

export interface CallInsights {
  window_days: number;
  turns: number;
  first_audio_ms: number | null;
  first_token_ms: number | null;
  empty_replies: number;
  bookings: number;
  callbacks: number;
  low_confidence: number;
}

export interface CallDetail {
  call: CallRow;
  agent: { id: string; name: string; voice_id: string; dialect: string; personality: string } | null;
  transcripts: TranscriptRow[];
  events: CallEventRow[];
  recordings: RecordingRow[];
  usage: UsageRow[];
}

export interface DashboardData {
  range?: string;
  test_calls?: number;
  cost_per_call?: number;
  metric_definitions?: Record<string, string>;
  calls_in_range?: number;
  calls_today: number;
  calls_yesterday: number;
  active_calls: number;
  calls_14d: number;
  calls_7d: number;
  avg_duration_seconds: number;
  resolved_count: number;
  transfer_rate: number;
  resolution_rate: number;
  abandoned_rate: number;
  barge_ins_14d: number;
  avg_turns: number;
  outcome_distribution: { key: string; label: string; value: number; color: string }[];
  calls_by_day: { date: string; total: number; transferred: number; completed: number; abandoned: number }[];
  usage: {
    stt_minutes: number;
    tts_characters: number;
    llm_tokens: number;
    telephony_minutes: number;
    cost: number;
    by_day: { date: string; cost: number; stt_minutes: number; tts_characters: number; llm_tokens: number }[];
  };
  agents: {
    id: string;
    name: string;
    status: string;
    voice_id: string;
    calls: number;
    completed: number;
    transferred: number;
    avg_duration: number;
    barge_ins: number;
  }[];
  recent_calls: {
    id: string;
    agent_id: string | null;
    caller_number: string | null;
    status: string;
    outcome: string | null;
    duration_seconds: number;
    started_at: string;
    source: string;
  }[];
  engine_mode: string;
}

export interface WebKnowledgePage {
  id: string;
  title: string;
  url: string;
  agent_id?: string | null;
  created_at?: string;
  chunks?: string[];
}

export interface KnowledgeData {
  organization: { id: string; name: string; business_type: string | null } | null;
  profile: Record<string, string>;
  faqs: { id?: string; question: string; answer: string; keywords?: string | null }[];
  web_pages?: WebKnowledgePage[];
}

export interface KnowledgeDocument {
  id: string;
  title: string;
  filename?: string | null;
  agent_id?: string | null;
  mime_type?: string | null;
  size_bytes?: number | null;
  chunk_count?: number | null;
  created_at?: string;
}

export interface ProviderSetting {
  id: string;
  organization_id: string;
  category: string;
  provider: string;
  model: string;
  config: Record<string, unknown> | null;
  is_active: boolean;
  status: string;
  last_checked_at?: string | null;
}

export interface EngineStatus {
  engine: {
    name: string;
    version: string;
    mode: string;
    groq_configured: boolean;
    pipeline: string[];
    capabilities: Record<string, boolean>;
    asterisk: Record<string, string>;
    providers: Record<string, unknown>;
  };
  health: Record<string, { provider: string; model?: string | null; status: string } & Record<string, unknown>>;
  settings: ProviderSetting[];
  groq_key_configured: boolean;
}

export interface TransferDestination {
  id: string;
  organization_id: string;
  label: string;
  number: string;
  strategy: string;
  is_authorized: boolean;
  notes: string | null;
  created_at: string;
}

export interface SipTrunk {
  id: string;
  organization_id: string;
  name: string;
  host: string;
  port: number;
  username: string | null;
  transport: string;
  codec: string;
  status: string;
  max_concurrent: number;
  created_at: string;
}

export interface PhoneNumber {
  id: string;
  organization_id: string;
  number: string;
  number_type: string;
  provider: string;
  status: string;
  assigned_agent_id: string | null;
  agent_name?: string | null;
  created_at: string;
}

export interface TeamMember {
  id: string;
  organization_id: string;
  role: string;
  status: string;
  invited_email: string | null;
  full_name?: string;
  email?: string | null;
  invite_url?: string | null;
  invite_expired?: boolean;
  created_at: string;
}

export interface AuditLog {
  id: string;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  user_email: string | null;
  details: Record<string, unknown> | null;
  created_at: string;
}

export interface UsagePageData {
  records: UsageRow[];
  total_records: number;
  days: number;
  summary: Record<string, number>;
  type_labels: Record<string, string>;
  by_day: { date: string; cost: number }[];
  by_provider: { provider: string; cost: number; records: number }[];
}

export interface ProviderRuntimeStatus {
  provider: string;
  model: string | null;
  live?: boolean;
  error: string | null;
  note: string;
}

export interface EngineTurnResult {
  provider_status?: { llm: ProviderRuntimeStatus; stt: ProviderRuntimeStatus; tts: ProviderRuntimeStatus };
  reply: string;
  chunks: string[];
  intent: string;
  entities: Record<string, unknown>;
  generation_id: number;
  cancelled_previous: boolean;
  actions: {
    type: string;
    destination_id: string;
    label: string;
    number: string;
    strategy: string;
    reason: string;
  }[];
  engine: { mode: string; groq_configured: boolean };
}

export interface EngineSessionResult {
  call_id: string;
  session_id: string;
  greeting: string;
  chunks: string[];
  generation_id: number;
  agent: { id: string; name: string; voice_id: string; dialect: string; personality: string };
  system_prompt_preview: string;
  engine: EngineStatus['engine'];
}

export interface EngineEndResult {
  call_id: string;
  outcome: string;
  status: string;
  duration_seconds: number;
  turns: number;
  barge_ins: number;
  usage: { stt_minutes?: number; tts_characters?: number; llm_tokens?: number; cost?: number };
  already_ended?: boolean;
}
