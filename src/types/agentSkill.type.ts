import { z } from 'zod';

/**
 * 코딩 에이전트에 붙이는 기본 스킬(BE Dvely/Dvely_springboot#725).
 *
 * Claude Code·Codex 가 작업을 시작할 때 서버가 스킬 파일을 작업 폴더에 함께 넣는다. 사용자는 무엇이 붙는지 보고
 * 통째로 끌 수 있다(스킬마다 고르지는 않는다). 응답은 `GET /agent/ai-providers` 처럼 `ApiResponse` 봉투에 담겨 온다 —
 * 아래 스키마는 봉투를 벗긴 `data` 의 모양이다.
 *
 * 서버와 나란히 만들고 있어 아직 배포되지 않은 서버도 있다. 그래서 새 필드는 `.optional()` 로 받고 비었는지는
 * 화면이 판단한다. 단 `enabled` 는 없으면 스위치를 그릴 수 없어 필수로 둔다 — 빠지면 파싱이 실패하고, 화면은 조회
 * 실패와 같이 조용히 감춘다.
 */
const agentSkillSchema = z.object({
  /** 스킬 이름(폴더 이름). 예: `frontend-design` */
  name: z.string().optional(),
  /** 한 줄 설명. 사람이 읽는 우리말 */
  summary: z.string().optional(),
  /** 어디서 왔는가. 예: `anthropics/skills`, `Qeploy` */
  source: z.string().optional(),
  /** 출처 주소. Qeploy 가 쓴 스킬은 없다 */
  sourceUrl: z.string().nullable().optional(),
  /** 라이선스. 예: `Apache-2.0` */
  license: z.string().optional(),
});

/** GET·PUT /agent/skills 응답 */
const agentSkillSettingsSchema = z.object({
  /** 이 사용자에게 기본 스킬을 붙이는가 */
  enabled: z.boolean(),
  /** 스킬이 붙는 제공자. 메시지 요청의 aiProvider 와 같은 값(`CLAUDE_CODE`, `CODEX`) */
  appliesTo: z.array(z.string()).optional(),
  skills: z.array(agentSkillSchema).optional(),
});

/** PUT /agent/skills 요청 */
const putAgentSkillSettingsReqSchema = z.object({
  enabled: z.boolean(),
});

/**
 * 출처 링크로 걸어도 되는 주소인가.
 *
 * 서버가 주는 값이지만 `href` 에 그대로 넣는 자리라 http(s) 만 링크로 만든다. 나머지는 이름만 글자로 보인다.
 */
function isSafeSkillSourceUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

type AgentSkill = z.infer<typeof agentSkillSchema>;
type AgentSkillSettings = z.infer<typeof agentSkillSettingsSchema>;
type PutAgentSkillSettingsReqType = z.infer<typeof putAgentSkillSettingsReqSchema>;

export {
  agentSkillSchema,
  agentSkillSettingsSchema,
  isSafeSkillSourceUrl,
  putAgentSkillSettingsReqSchema,
  type AgentSkill,
  type AgentSkillSettings,
  type PutAgentSkillSettingsReqType,
};
