import { useCallback, useMemo, useRef, useState } from 'react';
import { getAgentTaskEventList, postAgentTaskPreviewRevert } from '@/api/agent';
import { extractApiErrorMessage } from '@/utils/response';
import type { PinBounds, PreviewShot } from '@/lib/previewPin';
import type { PreviewCompare } from '@/components/layout/project/PreviewCompareCard';

/**
 * 변경 전후 비교의 흐름.
 *
 * 1. 요청을 보내기 직전, 프리뷰가 떠 있고 브리지가 찍기를 알면 지금 화면을 찍는다(고치기 전).
 * 2. 그 작업이 끝나면(DONE·결과 승인 대기) 정말 코드를 고친 작업인지 이벤트로 본다 — 묻기만 한 요청이면 비교를 버린다.
 * 3. 프리뷰를 한 번 새로 띄우고, 새 문서의 브리지가 준비되면 다시 찍는다(고친 뒤). 작업 중에 문서가 새로 떠도
 *    끝나기 전이면 찍지 않는다 — 아직 고치는 중일 수 있다.
 * 4. 사람이 그대로 두기·되돌리기를 고른다. 되돌리기는 서버가 떠 둔 고치기 전 파일로 프리뷰를 되돌린다.
 *
 * 찍은 그림은 이 화면의 메모리에만 있다. 새로고침하면 비교는 사라진다(작업과 결과는 그대로).
 */

type Entry = PreviewCompare & {
  /** 고치기 전을 찍을 때까지 새로 뜬 문서 수. 이보다 뒤에 뜬 문서에서만 고친 뒤를 찍는다 */
  frameAtBefore: number;
  settled: boolean;
  capturing: boolean;
};

const SETTLED_WITH_CHANGE = new Set(['DONE', 'WAITING_RESULT_APPROVAL']);
const SETTLED_WITHOUT_CHANGE = new Set(['FAILED', 'CANCELLED']);
/** 새 문서가 그려지고 글꼴이 자리 잡을 틈 */
const AFTER_CAPTURE_DELAY_MS = 700;

export type PreviewCompareController = {
  compares: Record<string, PreviewCompare>;
  captureBeforeSend: () => Promise<PreviewShot | null>;
  onStarted: (taskId: string, before: PreviewShot, pins: PinBounds[]) => void;
  onSettled: (taskId: string, status: string) => void;
  onKeep: (taskId: string) => void;
  onRevert: (taskId: string) => void;
};

export function usePreviewCompare({ reloadPreview }: { reloadPreview: () => void }) {
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const entriesRef = useRef(entries);
  const captureRef = useRef<(() => Promise<PreviewShot | null>) | null>(null);
  const frameSeq = useRef(0);

  const update = useCallback((taskId: string, patch: (entry: Entry) => Entry | null) => {
    const current = entriesRef.current[taskId];
    if (!current) return;
    const next = { ...entriesRef.current };
    const changed = patch(current);
    if (changed) next[taskId] = changed;
    else delete next[taskId];
    entriesRef.current = next;
    setEntries(next);
  }, []);

  const captureAfter = useCallback(async () => {
    const capture = captureRef.current;
    if (!capture) return;
    const due = Object.values(entriesRef.current).filter(
      (entry) => entry.settled && !entry.after && !entry.capturing && entry.frameAtBefore < frameSeq.current,
    );
    if (due.length === 0) return;
    due.forEach((entry) => update(entry.taskId, (e) => ({ ...e, capturing: true })));
    await new Promise((resolve) => window.setTimeout(resolve, AFTER_CAPTURE_DELAY_MS));
    const shot = await (captureRef.current ?? capture)();
    due.forEach((entry) =>
      update(entry.taskId, (e) =>
        shot ? { ...e, after: shot, state: 'ready', capturing: false } : { ...e, capturing: false },
      ),
    );
  }, [update]);

  /** 프리뷰 패널이 새 문서마다 부른다. 찍을 수 있으면 함수를, 아니면 null */
  const onCaptureReady = useCallback(
    (capture: (() => Promise<PreviewShot | null>) | null) => {
      captureRef.current = capture;
      if (!capture) return;
      frameSeq.current += 1;
      void captureAfter();
    },
    [captureAfter],
  );

  const captureBeforeSend = useCallback(async () => {
    const capture = captureRef.current;
    return capture ? capture() : null;
  }, []);

  const onStarted = useCallback((taskId: string, before: PreviewShot, pins: PinBounds[]) => {
    const next = {
      ...entriesRef.current,
      [taskId]: {
        taskId,
        before,
        after: null,
        pins,
        state: 'waiting' as const,
        error: null,
        frameAtBefore: frameSeq.current,
        settled: false,
        capturing: false,
      },
    };
    entriesRef.current = next;
    setEntries(next);
  }, []);

  const onSettled = useCallback(
    (taskId: string, status: string) => {
      const entry = entriesRef.current[taskId];
      if (!entry || entry.settled) return;
      if (SETTLED_WITHOUT_CHANGE.has(status)) {
        if (!entry.after) update(taskId, () => null);
        return;
      }
      if (!SETTLED_WITH_CHANGE.has(status)) return; // 계획 승인·되묻기 — 아직 고치지 않았다
      void getAgentTaskEventList(taskId)
        .then((events) => events.some((event) => event.agentType === 'CODE' || event.type === 'PREVIEW_STARTING'))
        .catch(() => true)
        .then((changedCode) => {
          if (!changedCode) {
            update(taskId, () => null);
            return;
          }
          update(taskId, (e) => ({ ...e, settled: true }));
          // 고친 코드로 다시 뜬 프리뷰를 확실히 새로 읽는다. 새 문서의 브리지가 준비되면 onCaptureReady 가 찍는다
          reloadPreview();
        });
    },
    [reloadPreview, update],
  );

  const onKeep = useCallback((taskId: string) => update(taskId, (e) => ({ ...e, state: 'kept', error: null })), [update]);

  const onRevert = useCallback(
    (taskId: string) => {
      update(taskId, (e) => ({ ...e, state: 'reverting', error: null }));
      void postAgentTaskPreviewRevert(taskId)
        .then(() => {
          update(taskId, (e) => ({ ...e, state: 'reverted' }));
          reloadPreview();
        })
        .catch((error: unknown) => {
          update(taskId, (e) => ({
            ...e,
            state: 'ready',
            error: extractApiErrorMessage(error) ?? '되돌리지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
          }));
        });
    },
    [reloadPreview, update],
  );

  const compares = useMemo(() => {
    const out: Record<string, PreviewCompare> = {};
    for (const [taskId, entry] of Object.entries(entries)) {
      out[taskId] = {
        taskId: entry.taskId,
        before: entry.before,
        after: entry.after,
        pins: entry.pins,
        state: entry.state,
        error: entry.error,
      };
    }
    return out;
  }, [entries]);

  const controller: PreviewCompareController = useMemo(
    () => ({ compares, captureBeforeSend, onStarted, onSettled, onKeep, onRevert }),
    [compares, captureBeforeSend, onStarted, onSettled, onKeep, onRevert],
  );

  return { controller, onCaptureReady };
}
