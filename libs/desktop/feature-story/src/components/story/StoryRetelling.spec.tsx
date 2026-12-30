import { fireEvent, render, screen, within } from '@testing-library/react';
import { projectStoryFacts } from '@evidence/model-core';
import {
  createDesktopStoryFixture,
  storyFlow,
} from '@evidence/desktop-testing/story';
import { expect, it, vi } from 'vitest';
import { StoryScriptView } from './StoryScriptView';

const projection = projectStoryFacts(storyFlow(), createDesktopStoryFixture());
const first = projection.scenes.find((scene) => scene.origin === 'local')!;
const panel = () =>
  within(screen.getByRole('region', { name: '业务故事复述' }));
const click = (name: string) =>
  fireEvent.click(panel().getByRole('button', { name }));

it('retells old stories, limits confirmation to one workspace and invalidates changed evidence even when the prose is the same', () => {
  const onCompare = vi.fn();
  const review = { workspace: 'a', modelId: 'retelling-review', onCompare };
  const view = (workspace: string, scene = first) => (
    <StoryScriptView
      projection={{
        ...projection,
        storytelling: undefined,
        source: 'authored',
        scenes: [scene],
      }}
      retellingReview={{ ...review, workspace }}
      onQuestion={vi.fn()}
      onSystemFieldsChange={vi.fn()}
    />
  );
  const a = render(view('a'));
  click('从头讲一遍');
  expect(panel().getByText(first.narrative.prose)).toBeVisible();
  click('故事说得对');
  expect(panel().getByText('本机已核对这段叙述')).toBeVisible();
  a.unmount();
  const b = render(view('b'));
  click('从头讲一遍');
  expect(panel().getByText('这段经历符合实际吗？')).toBeVisible();
  b.rerender(view('a'));
  expect(panel().getByText('本机已核对这段叙述')).toBeVisible();
  b.rerender(
    view('a', {
      ...first,
      documentCard: { ...first.documentCard, referenceCode: 'another-receipt' },
    }),
  );
  expect(panel().getByText('故事有变化，请重新核对')).toBeVisible();
  click('故事说得对');
  click('撤销确认');
  expect(panel().getByText('这段经历符合实际吗？')).toBeVisible();
  click('还有其他情况');
  expect(onCompare).toHaveBeenCalledOnce();
});

it('lets a reviewer jump back from the outcome to amend the opening activity', async () => {
  const onCorrect = vi.fn(async () => true);
  const onCompare = vi.fn();
  const trial = {
    id: 'view',
    actor: '小林',
    activity: '查看',
    workObject: '房源',
  };
  render(
    <StoryScriptView
      projection={{
        ...projection,
        source: 'authored',
        scenes: [first],
        storytelling: { activities: [trial] },
      }}
      retellingReview={{
        workspace: 'a',
        modelId: 'retelling-edit',
        onCompare,
      }}
      onCorrect={onCorrect}
      onQuestion={vi.fn()}
      onSystemFieldsChange={vi.fn()}
    />,
  );
  click('从头讲一遍');
  expect(panel().queryByText('符合实际')).toBeNull();
  click('下一句');
  click('还有其他情况');
  expect(onCompare).toHaveBeenCalledWith(
    expect.objectContaining({
      scene: expect.objectContaining({ stepId: first.stepId }),
    }),
  );
  click('需要纠正');
  click('1. 小林查看房源');
  fireEvent.change(panel().getByLabelText('工作对象'), {
    target: { value: '可预订日期' },
  });
  click('保存纠正');
  expect(
    await panel().findByRole('button', { name: '这里不对' }),
  ).toBeVisible();
  expect(onCorrect).toHaveBeenCalledWith({
    activity: { ...trial, workObject: '可预订日期' },
  });
});

it('allows a structural walkthrough without confirming model-generated facts', () => {
  render(
    <StoryScriptView
      projection={{ ...projection, source: 'structural', scenes: [first] }}
      onQuestion={vi.fn()}
      onSystemFieldsChange={vi.fn()}
    />,
  );
  click('从头讲一遍');
  expect(panel().getByText('按模型推演 · 仅预览')).toBeVisible();
  expect(panel().queryByText('符合实际')).toBeNull();
});
