import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import type {
  Agent, CallDetail, CallInsights, CallRow, DashboardData, EngineStatus, KnowledgeData,
  PhoneNumber, ProviderSetting, SipTrunk, TeamMember, TransferDestination, UsagePageData,
} from '../types';

export function useDashboard(orgId: string | null | undefined, range = '7d', custom?: { from?: string; to?: string }) {
  const params = new URLSearchParams({ range });
  if (custom?.from) params.set('from', custom.from);
  if (custom?.to) params.set('to', custom.to);
  return useQuery<DashboardData>({
    queryKey: ['dashboard', orgId, range, custom?.from || '', custom?.to || ''],
    queryFn: () => api<DashboardData>(`/api/dashboard?${params.toString()}`, { orgId }),
    enabled: Boolean(orgId),
    refetchInterval: 20000,
  });
}

export function useAgents(orgId: string | null | undefined) {
  return useQuery<{ agents: Agent[]; available_voices: { id: string; label: string; gender: string; style: string }[] }>({
    queryKey: ['agents', orgId],
    queryFn: () => api('/api/agents', { orgId }),
    enabled: Boolean(orgId),
  });
}

export function useAgent(orgId: string | null | undefined, agentId: string | null | undefined) {
  return useQuery<Agent | null>({
    queryKey: ['agent', orgId, agentId],
    queryFn: async () => {
      if (!agentId) return null;
      const data = await api<{ agents: Agent[] }>('/api/agents', { orgId });
      return data.agents.find((a) => a.id === agentId) || null;
    },
    enabled: Boolean(orgId && agentId),
  });
}

export function useCalls(
  orgId: string | null | undefined,
  filters: { status?: string; agent_id?: string; search?: string; from?: string; to?: string; page?: number },
) {
  const params = new URLSearchParams();
  if (filters.status) params.set('status', filters.status);
  if (filters.agent_id) params.set('agent_id', filters.agent_id);
  if (filters.search) params.set('search', filters.search);
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  params.set('page', String(filters.page || 1));
  params.set('limit', '20');
  const qs = params.toString();
  return useQuery<{ calls: CallRow[]; total: number; page: number; limit: number; insights?: CallInsights }>({
    queryKey: ['calls', orgId, qs],
    queryFn: () => api(`/api/calls?${qs}`, { orgId }),
    enabled: Boolean(orgId),
    refetchInterval: 15000,
  });
}

export function useCallDetail(orgId: string | null | undefined, callId: string | null | undefined) {
  return useQuery<CallDetail>({
    queryKey: ['call-detail', orgId, callId],
    queryFn: () => api<CallDetail>(`/api/calls?id=${callId}`, { orgId }),
    enabled: Boolean(orgId && callId),
  });
}

export function useKnowledge(orgId: string | null | undefined) {
  return useQuery<KnowledgeData>({
    queryKey: ['knowledge', orgId],
    queryFn: () => api<KnowledgeData>('/api/knowledge', { orgId }),
    enabled: Boolean(orgId),
  });
}

export function useUsage(orgId: string | null | undefined, days = 30, usageType?: string) {
  const qs = new URLSearchParams({ days: String(days) });
  if (usageType) qs.set('usage_type', usageType);
  return useQuery<UsagePageData>({
    queryKey: ['usage', orgId, days, usageType || ''],
    queryFn: () => api<UsagePageData>(`/api/usage?${qs.toString()}`, { orgId }),
    enabled: Boolean(orgId),
  });
}

export function useProviderSettings(orgId: string | null | undefined) {
  return useQuery<{ settings: ProviderSetting[]; health: EngineStatus['health']; engine: EngineStatus['engine']; groq_key_configured: boolean }>({
    queryKey: ['provider-settings', orgId],
    queryFn: () => api('/api/provider-settings', { orgId }),
    enabled: Boolean(orgId),
  });
}

export function useEngineStatus(orgId: string | null | undefined) {
  return useQuery<EngineStatus>({
    queryKey: ['engine-status', orgId],
    queryFn: () => api<EngineStatus>('/api/engine/status', { orgId }),
    enabled: Boolean(orgId),
    refetchInterval: 60000,
  });
}

export function useTransferDestinations(orgId: string | null | undefined) {
  return useQuery<TransferDestination[]>({
    queryKey: ['transfer-destinations', orgId],
    queryFn: () => api<TransferDestination[]>('/api/transfer-destinations', { orgId }),
    enabled: Boolean(orgId),
  });
}

export function useSipTrunks(orgId: string | null | undefined) {
  return useQuery<SipTrunk[]>({
    queryKey: ['sip-trunks', orgId],
    queryFn: () => api<SipTrunk[]>('/api/sip-trunks', { orgId }),
    enabled: Boolean(orgId),
  });
}

export function usePhoneNumbers(orgId: string | null | undefined) {
  return useQuery<{ numbers: PhoneNumber[]; agents: { id: string; name: string }[] }>({
    queryKey: ['phone-numbers', orgId],
    queryFn: () => api('/api/phone-numbers', { orgId }),
    enabled: Boolean(orgId),
  });
}

export function useTeam(orgId: string | null | undefined) {
  return useQuery<{ members: TeamMember[]; audit_logs: import('../types').AuditLog[]; my_role: string }>({
    queryKey: ['team', orgId],
    queryFn: () => api('/api/team', { orgId }),
    enabled: Boolean(orgId),
  });
}
