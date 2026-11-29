import { Popover } from 'radix-ui';
import { Puzzle } from 'lucide-react';
import { useAgentSkillSettingsQuery } from '@/api/agentSkills';
import AgentSkillsPanel from '@/components/layout/agentSkills/AgentSkillsPanel';
import { cn } from '@/lib/utils';

type AgentSkillsChipProps = {
  /** 입력창에서 고른 제공자. 스킬이 붙는 제공자(`appliesTo`)일 때만 칩을 그린다 */
  provider: string;
};

/**
 * 대화 입력창의 AI 선택 옆 "기본 스킬 켬/끔" 칩(#226).
 *
 * 누르면 작은 창에서 켜고 끄고, 무엇이 붙는지 본다. 설정을 못 읽었으면(서버가 아직 모르는 엔드포인트·오류) 아무것도
 * 그리지 않는다 — 고장 안내를 띄울 만한 기능이 아니다.
 */
function AgentSkillsChip({ provider }: AgentSkillsChipProps) {
  const { data: settings } = useAgentSkillSettingsQuery();
  if (!settings || !(settings.appliesTo ?? []).includes(provider)) return null;

  const count = settings.skills?.length ?? 0;
  const { enabled } = settings;

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          data-ga-label="기본 스킬 칩"
          className={cn(
            'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-[11px] font-semibold whitespace-nowrap transition',
            enabled
              ? 'border-[#c4b5fd] bg-[#f5f3ff] text-[#5b21b6] hover:bg-[#ede9fe]'
              : 'border-[#e2e8f0] bg-white text-[#64748b] hover:bg-[#f8fafc]',
          )}
        >
          <Puzzle className="size-3.5" aria-hidden />
          기본 스킬 {enabled ? '켬' : '끔'}
          {enabled && count > 0 ? <span className="font-medium text-[#7c3aed]">· {count}</span> : null}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label="기본 스킬"
          className="z-50 w-[320px] max-w-[calc(100vw-24px)] rounded-xl border border-[#e2e8f0] bg-white p-3.5 shadow-[0_12px_32px_rgba(15,23,42,0.14)] outline-none"
        >
          <AgentSkillsPanel settings={settings} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export default AgentSkillsChip;
