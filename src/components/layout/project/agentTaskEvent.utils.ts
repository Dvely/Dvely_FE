import {
  Code,
  Ellipsis,
  FilePenLine,
  FileText,
  FileX,
  Globe,
  MessageSquare,
  MonitorPlay,
  Rocket,
  Search,
  Server,
  Settings,
  SquareTerminal,
} from 'lucide-react';
import type { ComponentType } from 'react';
import type { AgentTaskEvent } from '@/types/agent.type';

/**
 * 진행 이벤트를 읽는 규칙.
 *
 * **type 으로 분기하지 않는다.** 서버가 종류를 계속 늘리기로 했으므로, 모르는 type 이
 * 와도 화면은 그것을 그냥 한 줄로 그리고 지나가야 한다. 대신 서버가 같이 보내주는
 * `status` 와 `stepIndex`/`stepTotal` 로 판단한다 — 이 둘은 종류가 늘어도 뜻이 안 바뀐다.
 *
 * 예외는 하나, **묶기**다. 코딩 에이전트가 도는 동안 한 일(#600)은 서버가 `CODING_` 으로
 * 시작하는 type 으로 보낸다. 한 실행에 수십 줄이라 그대로 두면 타임라인을 밀어내므로 그
 * 갈래만 이어진 것끼리 묶어 접는다. 묶지 못해도(모르는 type) 줄은 그대로 그려진다.
 *
 * 같은 갈래의 **모양**도 예외다. 한 일마다 아이콘을 달리하고 대상(파일·명령)을 따로 보여, 읽는
 * 중인지 고치는 중인지가 한눈에 보이게 한다. 아는 type 만 그렇게 그리고, 모르는 type 이나 모양이
 * 다른 글은 지금처럼 문장 한 줄로 떨어진다.
 */

/**
 * 단계 아이콘. 아는 것만 붙인다.
 *
 * 모르는 값에 라벨을 붙여 `RUNTIME_SETUP` 같은 원시 대문자를 그대로 내보내면 사용자에게는
 * 뜻이 없다. 아이콘이 없으면 그냥 점으로 떨어지고, 그래도 줄은 읽힌다 — 문장 자체는
 * 서버가 사용자 말로 적어 보내기 때문이다.
 */
const AGENT_TYPE_ICON: Record<string, ComponentType<{ className?: string }>> = {
  CHAT: MessageSquare,
  CODE: Code,
  DEPLOY: Rocket,
  DOMAIN_BIND: Globe,
  INFRA_OPERATE: Server,
  RUNTIME_SETUP: Settings,
};

/** 한 일의 아이콘. 바꾼 일(고치기·지우기)은 강조색으로 그린다 */
const ACTIVITY_ICON: Record<string, { icon: ComponentType<{ className?: string }>; changes: boolean }> = {
  CODING_READ: { icon: FileText, changes: false },
  CODING_EDIT: { icon: FilePenLine, changes: true },
  CODING_DELETE: { icon: FileX, changes: true },
  CODING_COMMAND: { icon: SquareTerminal, changes: false },
  CODING_SEARCH: { icon: Search, changes: false },
  CODING_MESSAGE: { icon: MessageSquare, changes: false },
  CODING_MORE: { icon: Ellipsis, changes: false },
  PREVIEW_STARTING: { icon: MonitorPlay, changes: false },
};

function findActivityStyle(type: string) {
  return ACTIVITY_ICON[type] ?? null;
}

const ACTIVITY_TARGET_SEPARATOR = ' · ';
const AGENT_SAYS_PREFIX = '에이전트: ';

/**
 * 한 일의 글을 "무엇을" 과 "어디에" 로 나눈다. 서버는 `파일 고치기 · styles.css` 처럼 보낸다.
 * 나눌 수 없으면 null — 그 줄은 문장 그대로 그린다. 에이전트의 말은 앞의 "에이전트: " 를
 * 걷어 낸다(말풍선 아이콘이 그 뜻이다).
 */
function splitActivityMessage(
  event: AgentTaskEvent,
): { label: string; target: string | null } | null {
  if (!findActivityStyle(event.type) || !event.message) return null;
  const message = event.message;
  if (event.type === 'CODING_MESSAGE' && message.startsWith(AGENT_SAYS_PREFIX)) {
    return { label: message.slice(AGENT_SAYS_PREFIX.length), target: null };
  }
  const at = message.indexOf(ACTIVITY_TARGET_SEPARATOR);
  if (at <= 0) return null;
  return { label: message.slice(0, at), target: message.slice(at + ACTIVITY_TARGET_SEPARATOR.length) };
}

/** 이 이벤트가 실패를 말하는가. type 이 아니라 status 로 본다 */
function isFailureEvent(event: AgentTaskEvent): boolean {
  return event.status === 'FAILED';
}

function findAgentTypeIcon(agentType: string | null) {
  if (!agentType) return null;
  return AGENT_TYPE_ICON[agentType] ?? null;
}

/**
 * 계획의 어디쯤인지.
 *
 * 스텝 이벤트에만 `stepIndex`/`stepTotal` 이 실리므로 **가장 마지막에 실려 온 값**을 쓴다.
 * 그 뒤에 온 생명주기 이벤트(COMPLETED 등)는 셋 다 null 이라 진행 표시를 지우면 안 된다
 * — 다 끝나가는 순간에 막대가 사라지면 오히려 되돌아간 것처럼 보인다.
 */
function findStepProgress(events: AgentTaskEvent[]): { index: number; total: number } | null {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const { stepIndex, stepTotal } = events[i];
    if (stepIndex != null && stepTotal != null && stepTotal > 0 && stepIndex > 0) {
      return { index: Math.min(stepIndex, stepTotal), total: stepTotal };
    }
  }
  return null;
}

/** 코딩 에이전트가 도는 동안 한 일 한 줄인가(#600). `CODING_` 갈래 전체 — 새 종류가 늘어도 묶인다 */
function isActivityEvent(event: AgentTaskEvent): boolean {
  return event.type.startsWith('CODING_');
}

/** 타임라인의 한 자리. 한 일이 이어지면 한 묶음이 된다 */
type TimelineItem =
  | { kind: 'event'; event: AgentTaskEvent }
  | { kind: 'activity'; key: number; events: AgentTaskEvent[] };

/**
 * 이어진 한 일을 묶는다. 사이에 다른 이벤트가 끼면 새 묶음이다 — 단계가 바뀐 뒤의 한 일을
 * 앞 단계의 것과 섞지 않는다. 묶음 열쇠는 첫 줄의 eventId 라 줄이 더 와도 바뀌지 않는다
 * (펼쳐 둔 것이 새 줄에 접히지 않는다).
 */
function groupTimelineEvents(events: AgentTaskEvent[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  for (const event of events) {
    const last = items.at(-1);
    if (isActivityEvent(event)) {
      if (last?.kind === 'activity') {
        last.events.push(event);
      } else {
        items.push({ kind: 'activity', key: event.eventId, events: [event] });
      }
    } else {
      items.push({ kind: 'event', event });
    }
  }
  return items;
}

/** 화면에 그릴 이벤트. 문장이 없는 것은 사용자에게 보여줄 게 없다 */
function selectVisibleEvents(events: AgentTaskEvent[]): AgentTaskEvent[] {
  return events.filter((event) => Boolean(event.message?.trim()));
}

/** 초 단위 경과를 사람 말로. 분을 넘기면 분부터 읽는 편이 빠르다 */
function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}초째`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes}분째` : `${minutes}분 ${rest}초째`;
}

export {
  findActivityStyle,
  findAgentTypeIcon,
  findStepProgress,
  formatElapsed,
  groupTimelineEvents,
  isActivityEvent,
  isFailureEvent,
  splitActivityMessage,
  selectVisibleEvents,
};
export type { TimelineItem };
