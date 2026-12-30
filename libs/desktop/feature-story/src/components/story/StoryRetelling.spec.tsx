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

it('lets a reviewer return from the outcome to amend the opening activity', async () => {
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
      onCompareStories={onCompare}
      onCorrect={onCorrect}
      onQuestion={vi.fn()}
      onSystemFieldsChange={vi.fn()}
    />,
  );
  click('从头讲一遍');
  click('下一句');
  click('还有其他情况');
  expect(onCompare).toHaveBeenCalledWith(
    expect.objectContaining({
      scene: expect.objectContaining({ stepId: first.stepId }),
    }),
  );
  click('上一句');
  click('这里不对');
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

it('labels a structural walkthrough as a preview', () => {
  render(
    <StoryScriptView
      projection={{ ...projection, source: 'structural', scenes: [first] }}
      onQuestion={vi.fn()}
      onSystemFieldsChange={vi.fn()}
    />,
  );
  click('从头讲一遍');
  expect(panel().getByText('按模型推演 · 仅预览')).toBeVisible();
});
