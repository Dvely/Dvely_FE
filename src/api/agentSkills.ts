import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Http from '@/utils/httpClients';
import { errorResponse, succesResponse, unwrapApiData } from '@/utils/response';
import type { ApiResponse } from '@/types/response.type';
import {
  agentSkillSettingsSchema,
  putAgentSkillSettingsReqSchema,
  type AgentSkillSettings,
} from '@/types/agentSkill.type';

const endpoint = '/agent/skills';

/**
 * 기본 스킬 설정의 캐시 자리.
 *
 * 대화 입력창의 칩과 설정의 AI 키 화면이 **같은 자리**를 본다. 화면마다 키를 나누면 한쪽에서 끈 것이 다른 쪽에는
 * 켜진 채로 남는다.
 */
const AGENT_SKILL_SETTINGS_QUERY_KEY = ['agent-skill-settings'] as const;

/**
 * 기본 스킬 설정 조회 API GET. `GET /agent/ai-providers` 와 같이 `ApiResponse` 봉투로 오고 `data` 를 벗겨 읽는다.
 *
 * 실패하면 화면은 칩과 설정 절을 조용히 감춘다 — 이 엔드포인트가 아직 없는 서버(404)에 붙어도 지금까지와 같다.
 */
async function getAgentSkillSettings(): Promise<AgentSkillSettings> {
  return Http.instance
    .get<ApiResponse<AgentSkillSettings>>(endpoint)
    .then((response) => {
      const body = succesResponse<ApiResponse<AgentSkillSettings>>(response);
      return agentSkillSettingsSchema.parse(unwrapApiData(body));
    })
    .catch(errorResponse());
}

/** 기본 스킬 켜고 끄기 API PUT. 바뀐 설정 전체를 돌려받는다 */
async function putAgentSkillSettings(enabled: boolean): Promise<AgentSkillSettings> {
  const payload = putAgentSkillSettingsReqSchema.parse({ enabled });
  return Http.instance
    .put<ApiResponse<AgentSkillSettings>>(endpoint, payload)
    .then((response) => {
      const body = succesResponse<ApiResponse<AgentSkillSettings>>(response);
      return agentSkillSettingsSchema.parse(unwrapApiData(body));
    })
    .catch(errorResponse());
}

/** 기본 스킬 설정 Query Hook. 자주 바뀌지 않아 폴링하지 않고, 없는 서버를 두드리지 않게 다시 묻지 않는다 */
function useAgentSkillSettingsQuery() {
  return useQuery({
    queryKey: AGENT_SKILL_SETTINGS_QUERY_KEY,
    queryFn: getAgentSkillSettings,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

/**
 * 기본 스킬 켜고 끄기.
 *
 * 누르는 즉시 바뀐 모습으로 그리고(낙관적), 서버가 거절하면 누르기 전 값으로 되돌린다. 성공하면 서버가 준 값으로
 * 맞춘다.
 */
function useAgentSkillToggleMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: putAgentSkillSettings,
    onMutate: async (enabled: boolean) => {
      await queryClient.cancelQueries({ queryKey: AGENT_SKILL_SETTINGS_QUERY_KEY });
      const previous = queryClient.getQueryData<AgentSkillSettings>(AGENT_SKILL_SETTINGS_QUERY_KEY);
      if (previous) {
        queryClient.setQueryData<AgentSkillSettings>(AGENT_SKILL_SETTINGS_QUERY_KEY, { ...previous, enabled });
      }
      return { previous };
    },
    onError: (_error, _enabled, context) => {
      if (context?.previous) {
        queryClient.setQueryData(AGENT_SKILL_SETTINGS_QUERY_KEY, context.previous);
      }
    },
    onSuccess: (settings) => {
      queryClient.setQueryData(AGENT_SKILL_SETTINGS_QUERY_KEY, settings);
    },
  });
}

export {
  AGENT_SKILL_SETTINGS_QUERY_KEY,
  getAgentSkillSettings,
  putAgentSkillSettings,
  useAgentSkillSettingsQuery,
  useAgentSkillToggleMutation,
};
