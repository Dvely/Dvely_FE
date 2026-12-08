// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import PreviewCompareCard, { type PreviewCompare } from '@/components/layout/project/PreviewCompareCard';
import { parseBridgeMessage } from '@/lib/previewPin';

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const BEFORE = { image: 'data:image/webp;base64,QkVGT1JF', width: 1600, height: 1000 };
const AFTER = { image: 'data:image/webp;base64,QUZURVI=', width: 1600, height: 1000 };

function compare(patch: Partial<PreviewCompare> = {}): PreviewCompare {
  return {
    taskId: 'task-1',
    before: BEFORE,
    after: AFTER,
    state: 'ready',
    error: null,
    ...patch,
  };
}

describe('PreviewCompareCard', () => {
  it('고치기 전과 고친 뒤를 겹쳐 보이고, 그대로 두기·되돌리기를 고른다', () => {
    const onKeep = vi.fn();
    const onRevert = vi.fn();
    render(<PreviewCompareCard compare={compare()} canDecide onKeep={onKeep} onRevert={onRevert} />);

    expect(screen.getByAltText('고치기 전 화면').getAttribute('src')).toBe(BEFORE.image);
    expect(screen.getByAltText('고친 뒤 화면').getAttribute('src')).toBe(AFTER.image);
    // 막대는 끌 수 있다(키보드·화면 읽기 프로그램으로도)
    const slider = screen.getByRole('slider', { name: /나누는 위치/ });
    fireEvent.change(slider, { target: { value: '30' } });
    expect((screen.getByAltText('고치기 전 화면') as HTMLImageElement).style.clipPath).toBe('inset(0 70% 0 0)');

    fireEvent.click(screen.getByRole('button', { name: '그대로 두기' }));
    fireEvent.click(screen.getByRole('button', { name: /되돌리기/ }));
    expect(onKeep).toHaveBeenCalledOnce();
    expect(onRevert).toHaveBeenCalledOnce();
  });

  it('고친 화면을 기다리는 동안은 고르지 못한다', () => {
    render(<PreviewCompareCard compare={compare({ after: null, state: 'waiting' })} canDecide onKeep={vi.fn()} onRevert={vi.fn()} />);

    expect(screen.getByText('고친 화면이 뜨면 여기서 비교해요')).toBeTruthy();
    // 고를 것이 아직 없으니 버튼을 그리지 않는다(꺼진 버튼이 승인 카드 위에 떠 있으면 무엇을 고르라는지 헷갈린다)
    expect(screen.queryByRole('button', { name: '그대로 두기' })).toBeNull();
    expect(screen.queryByRole('slider')).toBeNull();
  });

  it('저장소가 있으면 결과 승인으로 안내하고, 되돌린 뒤·실패는 그대로 말한다', () => {
    const { rerender } = render(
      <PreviewCompareCard compare={compare()} canDecide={false} onKeep={vi.fn()} onRevert={vi.fn()} />,
    );
    expect(screen.getByText('반영할지는 아래 결과 승인에서 정해요.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /되돌리기/ })).toBeNull();

    rerender(<PreviewCompareCard compare={compare({ state: 'reverted' })} canDecide onKeep={vi.fn()} onRevert={vi.fn()} />);
    expect(screen.getByText(/되돌렸어요/)).toBeTruthy();

    rerender(
      <PreviewCompareCard
        compare={compare({ error: '그 뒤로 프리뷰가 새로 떠서 되돌릴 수 없습니다.' })}
        canDecide
        onKeep={vi.fn()}
        onRevert={vi.fn()}
      />,
    );
    expect(screen.getByText('그 뒤로 프리뷰가 새로 떠서 되돌릴 수 없습니다.')).toBeTruthy();
  });

  it('크게 보기는 화면 가득 펼치고 Esc 로 닫힌다', () => {
    render(<PreviewCompareCard compare={compare()} canDecide onKeep={vi.fn()} onRevert={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /크게 보기/ }));
    expect(screen.getByRole('dialog', { name: /크게 보기/ })).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('짚은 자리 점선을 그림 위에 그리지 않는다 (#225)', () => {
    render(<PreviewCompareCard compare={compare()} canDecide onKeep={vi.fn()} onRevert={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /크게 보기/ }));

    // 카드와 크게 보기 어디에도 점선 테두리가 없다
    expect(document.querySelector('.border-dashed')).toBeNull();
  });
});

describe('크게 보기의 밀어 보기 · 나란히 보기 (#225)', () => {
  function openLarge() {
    render(<PreviewCompareCard compare={compare()} canDecide onKeep={vi.fn()} onRevert={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /크게 보기/ }));
    return within(screen.getByRole('dialog', { name: /크게 보기/ }));
  }

  it('처음에는 밀어 보기다', () => {
    const dialog = openLarge();

    const switcher = dialog.getByRole('group', { name: '비교 방식' });
    expect(within(switcher).getByRole('button', { name: '밀어 보기' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(switcher).getByRole('button', { name: '나란히 보기' }).getAttribute('aria-pressed')).toBe('false');
    expect(dialog.getByRole('slider', { name: /나누는 위치/ })).toBeTruthy();
  });

  it('나란히 보기는 두 장을 이름표와 함께 같은 배율로 나란히 놓고, 고르기는 그대로 둔다', () => {
    const dialog = openLarge();

    fireEvent.click(dialog.getByRole('button', { name: '나란히 보기' }));

    expect(dialog.getByRole('button', { name: '나란히 보기' }).getAttribute('aria-pressed')).toBe('true');
    expect(dialog.queryByRole('slider')).toBeNull();
    const figures = dialog.getAllByRole('figure');
    expect(figures.map((figure) => figure.querySelector('figcaption')?.textContent)).toEqual(['고치기 전', '고친 뒤']);
    const before = within(figures[0]).getByAltText('고치기 전 화면') as HTMLImageElement;
    const after = within(figures[1]).getByAltText('고친 뒤 화면') as HTMLImageElement;
    expect(before.getAttribute('src')).toBe(BEFORE.image);
    expect(after.getAttribute('src')).toBe(AFTER.image);
    // 잘리지 않는다 — 밀어 보기처럼 한쪽만 잘라 내지 않는다
    expect(before.style.clipPath).toBe('');
    expect(dialog.getByRole('button', { name: '그대로 두기' })).toBeTruthy();
    expect(dialog.getByRole('button', { name: /되돌리기/ })).toBeTruthy();

    fireEvent.click(dialog.getByRole('button', { name: '밀어 보기' }));
    expect(dialog.getByRole('slider', { name: /나누는 위치/ })).toBeTruthy();
    expect(dialog.queryAllByRole('figure')).toHaveLength(0);
  });

  it('크기가 다른 두 장도 같은 배율로 담는다 — 칸은 둘을 모두 담는 크기를 따른다', () => {
    const taller = { image: AFTER.image, width: 1600, height: 1250 };
    render(
      <PreviewCompareCard compare={compare({ after: taller })} canDecide onKeep={vi.fn()} onRevert={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /크게 보기/ }));
    const dialog = within(screen.getByRole('dialog', { name: /크게 보기/ }));
    fireEvent.click(dialog.getByRole('button', { name: '나란히 보기' }));

    const before = dialog.getByAltText('고치기 전 화면') as HTMLImageElement;
    const after = dialog.getByAltText('고친 뒤 화면') as HTMLImageElement;
    // 폭은 같고, 높이는 각자 제 크기만큼 — 1000/1250 과 1250/1250
    expect(before.style.width).toBe('100%');
    expect(after.style.width).toBe('100%');
    expect(before.style.height).toBe('80%');
    expect(after.style.height).toBe('100%');
  });

  it('고른 방식을 이 브라우저에 기억한다', () => {
    const dialog = openLarge();
    fireEvent.click(dialog.getByRole('button', { name: '나란히 보기' }));
    cleanup();

    const reopened = openLarge();
    expect(reopened.getByRole('button', { name: '나란히 보기' }).getAttribute('aria-pressed')).toBe('true');
    expect(reopened.queryByRole('slider')).toBeNull();
  });

  it('저장소를 못 쓰는 브라우저에서도 밀어 보기로 열고, 바꾸기도 된다', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });

    const dialog = openLarge();
    expect(dialog.getByRole('button', { name: '밀어 보기' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(dialog.getByRole('button', { name: '나란히 보기' }));
    expect(dialog.getByRole('button', { name: '나란히 보기' }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('브리지의 화면 찍기 답', () => {
  const frame = { qeploy: 'pin', v: 1, type: 'capture', id: 'p3' };

  it('그림 data URL 만 받는다', () => {
    expect(parseBridgeMessage({ ...frame, image: BEFORE.image, width: 1600, height: 1000 })).toEqual({
      type: 'capture',
      id: 'p3',
      shot: BEFORE,
    });
    // 못 찍었으면 null — 비교 없이 넘어간다
    expect(parseBridgeMessage({ ...frame, image: null })).toEqual({ type: 'capture', id: 'p3', shot: null });
    // 그림이 아닌 data URL·다른 주소는 버린다
    expect(parseBridgeMessage({ ...frame, image: 'data:text/html;base64,PHNjcmlwdD4=', width: 1, height: 1 })).toEqual({
      type: 'capture',
      id: 'p3',
      shot: null,
    });
    expect(parseBridgeMessage({ ...frame, image: 'https://evil.test/x.png', width: 1, height: 1 })).toEqual({
      type: 'capture',
      id: 'p3',
      shot: null,
    });
  });
});
