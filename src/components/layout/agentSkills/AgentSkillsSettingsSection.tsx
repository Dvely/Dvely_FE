import { useAgentSkillSettingsQuery } from '@/api/agentSkills';
import AgentSkillsPanel from '@/components/layout/agentSkills/AgentSkillsPanel';

/**
 * 설정 > AI API 키 화면의 기본 스킬 절(#226). 대화 입력창의 칩과 같은 설정을 본다.
 *
 * 설정을 못 읽었으면 절째 감춘다. 키 등록이 이 화면의 본론이라, 곁가지가 실패했다고 오류를 띄우지 않는다.
 */
function AgentSkillsSettingsSection() {
  const { data: settings } = useAgentSkillSettingsQuery();
  if (!settings) return null;

  return (
    <section
      aria-label="코딩 에이전트 기본 스킬"
      className="rounded-2xl border border-[#e2e8f0] bg-white p-5"
      data-testid="agent-skills-settings"
    >
      <AgentSkillsPanel settings={settings} variant="settings" />
    </section>
  );
}

export default AgentSkillsSettingsSection;
