import { useId } from 'react';
import { ExternalLink } from 'lucide-react';
import { useAgentSkillToggleMutation } from '@/api/agentSkills';
import MeSettingsToggle from '@/components/layout/me/MeSettingsToggle';
import { aiProviderLabel } from '@/types/aiProvider.type';
import { isSafeSkillSourceUrl, type AgentSkillSettings } from '@/types/agentSkill.type';
import { cn } from '@/lib/utils';

type AgentSkillsPanelProps = {
  settings: AgentSkillSettings;
  /** 설정 화면이면 제목을 크게. 입력창의 작은 창은 촘촘하게 */
  variant?: 'popover' | 'settings';
};

/**
 * 기본 스킬 켜고 끄기와 붙는 스킬 목록(#226).
 *
 * 대화 입력창의 칩과 설정의 AI 키 화면이 같은 것을 그린다 — 두 벌로 두면 한쪽만 고쳐진다. 켜고 끄기는 누르는 즉시
 * 바뀌어 보이고, 서버가 거절하면 되돌린 뒤 그 자리에 한 줄로 말한다(이 앱에는 토스트가 없다. 오류는 그 자리에 쓴다).
 */
function AgentSkillsPanel({ settings, variant = 'popover' }: AgentSkillsPanelProps) {
  const headingId = useId();
  const toggle = useAgentSkillToggleMutation();
  const { enabled } = settings;
  const skills = settings.skills ?? [];
  const agents = (settings.appliesTo ?? []).map(aiProviderLabel).join('·') || '코딩 에이전트';
  const isSettings = variant === 'settings';

  return (
    <div className="flex flex-col gap-3" aria-labelledby={headingId} role="group">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p
            id={headingId}
            className={cn('font-bold text-[#0f172a]', isSettings ? 'text-[15px]' : 'text-[13px]')}
          >
            기본 스킬 붙이기
          </p>
          <p className={cn('mt-1 leading-relaxed break-keep text-[#64748b]', isSettings ? 'text-[12px]' : 'text-[11px]')}>
            {agents} 가 작업할 때 디자인·품질 스킬을 함께 읽습니다
          </p>
        </div>
        <MeSettingsToggle
          checked={enabled}
          label="기본 스킬 붙이기"
          disabled={toggle.isPending}
          onChange={(next) => toggle.mutate(next)}
        />
      </div>

      {toggle.isError ? (
        <p role="alert" className="text-[12px] leading-relaxed text-[#dc2626]">
          기본 스킬을 {toggle.variables ? '켜지' : '끄지'} 못해 그대로 두었습니다. 잠시 뒤 다시 시도해 주세요.
        </p>
      ) : null}

      {skills.length > 0 ? (
        <div className="flex flex-col gap-1.5 border-t border-[#f1f5f9] pt-3">
          <p className="text-[11px] font-semibold text-[#94a3b8]">
            {enabled ? '붙는 스킬' : '켜면 붙는 스킬'}
          </p>
          <ul className={cn('flex flex-col gap-2.5 transition-opacity', !enabled && 'opacity-60')}>
            {skills.map((skill, index) => (
              <li key={skill.name || index} className="min-w-0">
                <p className="font-mono text-[12px] font-semibold break-all text-[#0f172a]">
                  {skill.name || '이름 없는 스킬'}
                </p>
                {skill.summary ? (
                  <p className="mt-0.5 text-[12px] leading-relaxed break-keep text-[#475569]">
                    {skill.summary}
                  </p>
                ) : null}
                <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-[#94a3b8]">
                  {skill.source ? (
                    <span>
                      출처{' '}
                      {isSafeSkillSourceUrl(skill.sourceUrl) ? (
                        <a
                          href={skill.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 font-medium text-[#64748b] underline-offset-2 hover:text-[#0f172a] hover:underline"
                        >
                          {skill.source}
                          <ExternalLink className="size-3" aria-hidden />
                        </a>
                      ) : (
                        <span className="font-medium text-[#64748b]">{skill.source}</span>
                      )}
                    </span>
                  ) : null}
                  {skill.source && skill.license ? <span aria-hidden>·</span> : null}
                  {skill.license ? (
                    <span>
                      라이선스 <span className="font-medium text-[#64748b]">{skill.license}</span>
                    </span>
                  ) : null}
                </p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export default AgentSkillsPanel;
