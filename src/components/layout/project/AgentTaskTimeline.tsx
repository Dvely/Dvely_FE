import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, CircleAlert } from 'lucide-react';
import type { AgentTaskEvent } from '@/types/agent.type';
import {
  findActivityStyle,
  findAgentTypeIcon,
  findStepProgress,
  formatElapsed,
  groupTimelineEvents,
  isFailureEvent,
  selectVisibleEvents,
  splitActivityMessage,
} from '@/components/layout/project/agentTaskEvent.utils';
import { formatSeoulHourMinute } from '@/lib/seoulTime';

/**
 * 지금 어디까지 왔는지.
 *
 * 서버가 단계마다 이벤트를 남긴다. 문장은 서버가 사용자 말로 적어 보내므로 그대로 쓴다
 * — 화면이 다시 서술하면 서버 문구와 두 벌이 되고, 종류가 늘 때마다 양쪽을 고쳐야 한다.
 *
 * 여기서 답해야 하는 물음은 둘이다. **"얼마나 남았나"** 와 **"멈춘 건가 오류인가"**.
 * 앞은 단계 막대가, 뒤는 마지막 줄의 표시가 답한다 — 도는 중이면 맥박이 뛰고 몇 초째인지
 * 세며, 실패면 그 줄이 빨갛게 선다.
 */

/** 이만큼 지나야 경과를 보여준다. 1초부터 세면 정상 속도의 작업에도 초시계가 붙는다 */
const QUIET_SECONDS_BEFORE_ELAPSED = 10;

/**
 * 한 일 묶음에서 늘 보이는 끝 줄 수(#600).
 *
 * "지금 무엇을 하는가" 에는 마지막 몇 줄이면 된다. 앞의 줄은 접어 두고 몇 개인지만 말한다
 * — 새 앱을 처음부터 만들면 한 실행에 수십 줄이라, 다 펼치면 계획·승인 줄이 화면 밖으로 밀린다.
 * 하나만 접히는 경우는 접는 단추가 그 줄보다 자리를 더 먹으니 접지 않는다.
 */
const ACTIVITY_TAIL = 3;

/**
 * 이 줄이 뜬 뒤로 얼마나 조용했는지.
 *
 * 서버가 적어 보낸 `createdAt` 이 아니라 **화면에 뜬 시각**부터 센다.
 *
 * 예전 주석은 "서버 시각에 오프셋이 없어서" 라고 적었는데 그 전제는 더 이상 사실이
 * 아니다 — 서버가 응답 직렬화 때 KST 오프셋을 붙이므로 빼도 맞는 값이 나온다. 그래도
 * 마운트 기준을 유지하는 이유는 여기서 필요한 것이 절대 시각이 아니라 **"멈춘 건가"에
 * 답할 숫자**이기 때문이다. 서버·브라우저 시계가 조금 어긋나도 이 숫자는 흔들리지 않는다.
 *
 * 새 이벤트가 오면 호출부가 `key` 를 바꿔 이 조각을 다시 마운트한다 — 그래서 여기에는
 * 초기화가 없다. effect 안에서 상태를 되돌리면 이벤트가 올 때마다 렌더가 한 번씩 더 돈다.
 */
function ElapsedSinceMount() {
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => setSeconds((prev) => prev + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);

  if (seconds < QUIET_SECONDS_BEFORE_ELAPSED) return null;

  return <span className="ml-1.5 text-[11px] text-[#94a3b8]">{formatElapsed(seconds)}</span>;
}

type AgentTaskTimelineProps = {
  events: AgentTaskEvent[];
  /**
   * 지금 도는 작업인가. 기본은 그렇다.
   *
   * 지난 작업의 기록을 다시 펼칠 때는 false 로 준다 — 마지막 줄의 맥박과 경과 초, 단계
   * 막대의 깜빡임은 "지금 이걸 하고 있다" 는 뜻이라, 다 끝난 기록에 붙으면 아직 도는
   * 것처럼 읽힌다.
   */
  live?: boolean;
};

function AgentTaskTimeline({ events, live = true }: AgentTaskTimelineProps) {
  const visibleEvents = selectVisibleEvents(events);
  const lastEvent = visibleEvents.at(-1) ?? null;
  const hasFailed = lastEvent != null && isFailureEvent(lastEvent);
  const step = findStepProgress(events);

  const [openGroups, setOpenGroups] = useState<ReadonlySet<number>>(() => new Set());

  if (visibleEvents.length === 0) return null;

  function toggleGroup(key: number) {
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function renderLine(event: AgentTaskEvent) {
    const isLast = event.eventId === lastEvent?.eventId;
    const isFailure = isFailureEvent(event);
    const activity = findActivityStyle(event.type);
    const AgentIcon = activity?.icon ?? findAgentTypeIcon(event.agentType);
    const parts = splitActivityMessage(event);

    return (
      <li
        key={event.eventId}
        className={`flex gap-2 text-[12px] leading-relaxed ${
          isFailure ? 'text-[#dc2626]' : isLast ? 'text-[#334155]' : 'text-[#64748b]'
        }`}
      >
        <span className="shrink-0 font-mono text-[11px] text-[#cbd5e1]">
          {formatSeoulHourMinute(event.createdAt)}
        </span>
        {/*
          단계 아이콘. 모르는 종류면 점으로 떨어진다 — 줄 시작이 늘 같은 폭이라야
          문장이 들쭉날쭉하지 않는다
        */}
        <span className="mt-0.5 flex size-3.5 shrink-0 items-center justify-center">
          {isFailure ? (
            <CircleAlert className="size-3.5" />
          ) : AgentIcon ? (
            <AgentIcon
              className={`size-3.5 ${activity?.changes ? 'text-[#7c3aed]' : 'text-[#a78bfa]'}`}
            />
          ) : (
            <span className="size-1 rounded-full bg-[#cbd5e1]" />
          )}
        </span>
        {/* 긴 경로는 서버가 앞을 잘라 보낸다. 줄이 넘치면 마우스를 올려 전체를 본다 */}
        <span className="min-w-0 break-all" title={event.message ?? undefined}>
          {parts ? (
            <>
              {parts.label}
              {parts.target ? (
                <code
                  className={`ml-1.5 rounded px-1 py-px font-mono text-[11px] ${
                    activity?.changes
                      ? 'bg-[#f5f3ff] text-[#6d28d9]'
                      : 'bg-[#f1f5f9] text-[#475569]'
                  }`}
                >
                  {parts.target}
                </code>
              ) : null}
            </>
          ) : (
            event.message
          )}
          {/*
            마지막 줄에만 붙는 표시가 "지금 이걸 하고 있다"를 말한다. 몇 분 걸리는
            단계에서 이게 없으면 같은 화면이 멈춘 것과 구분되지 않는다
          */}
          {live && isLast && !hasFailed ? (
            <>
              <span
                aria-hidden="true"
                className="ml-1.5 inline-block size-1.5 animate-pulse rounded-full bg-[#7c3aed] align-middle"
              />
              <ElapsedSinceMount key={event.eventId} />
            </>
          ) : null}
        </span>
      </li>
    );
  }

  return (
    <div className={live ? 'mb-2' : undefined}>
      {/*
        단계 막대. 칸을 단계 수만큼 쪼갠다 — 채운 비율 하나보다 "2단계 중 1단계"가 훨씬
        빨리 읽히고, 서버가 단계 수를 바꿔도 계산이 어긋나지 않는다.
      */}
      {step ? (
        <div className="mb-2 flex items-center gap-2">
          <div
            role="progressbar"
            aria-valuemin={1}
            aria-valuemax={step.total}
            aria-valuenow={step.index}
            aria-label="작업 단계"
            className="flex h-1 flex-1 gap-1"
          >
            {Array.from({ length: step.total }, (_, position) => {
              const stepNumber = position + 1;
              const isDone = stepNumber < step.index;
              const isCurrent = stepNumber === step.index;

              return (
                <span
                  key={stepNumber}
                  className={`h-1 flex-1 rounded-full ${
                    isDone
                      ? 'bg-[#7c3aed]'
                      : isCurrent
                        ? hasFailed
                          ? 'bg-[#dc2626]'
                          : live
                            ? 'animate-pulse bg-[#a78bfa]'
                            : 'bg-[#7c3aed]'
                        : 'bg-[#e2e8f0]'
                  }`}
                />
              );
            })}
          </div>
          <span className="shrink-0 text-[11px] font-medium text-[#94a3b8]">
            {step.index}/{step.total} 단계
          </span>
        </div>
      ) : null}

      <ol className="flex flex-col gap-1">
        {groupTimelineEvents(visibleEvents).map((item) => {
          if (item.kind === 'event') return renderLine(item.event);

          const hidden = item.events.length - ACTIVITY_TAIL;
          if (hidden <= 1) return item.events.map(renderLine);

          const isOpen = openGroups.has(item.key);
          const shown = isOpen ? item.events : item.events.slice(-ACTIVITY_TAIL);
          const Chevron = isOpen ? ChevronDown : ChevronRight;
          return [
            <li key={`activity-${item.key}`} className="flex gap-2 text-[12px] leading-relaxed">
              {/* 시각 칸만큼 비워 줄 시작을 맞춘다 */}
              <span aria-hidden="true" className="shrink-0 font-mono text-[11px] text-transparent">
                00:00
              </span>
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => toggleGroup(item.key)}
                className="flex items-center gap-1 text-[#7c3aed] hover:underline"
              >
                <Chevron className="size-3.5" />
                {isOpen ? '앞의 활동 접기' : `앞의 활동 ${hidden}개 보기`}
              </button>
            </li>,
            ...shown.map(renderLine),
          ];
        })}
      </ol>
    </div>
  );
}

export default AgentTaskTimeline;
