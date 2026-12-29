import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createDesktopFixture } from '@evidence/desktop-testing';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import { chooseOption } from '@evidence/desktop-testing/select';
import {
  chooseWorkbenchAction,
  findGlossary,
  readyCanvas,
  readyEngineeringCanvas,
  readyProject,
  selectCanvasFlow,
  showBusiness,
  showStoryDetails,
} from '../../../tests/editorScreenFixture';
import { EditorScreen } from './EditorScreen';

const editor = <EditorScreen rootPath="/models/procurement" />;
const relationActions = () =>
  within(screen.getByRole('group', { name: '关系操作' }));
const entityActions = () =>
  within(screen.getByRole('group', { name: '对象操作' }));
const rename = (label: string, value: string) => {
  fireEvent.click(screen.getByRole('button', { name: '重命名' + label }));
  const popover = within(
    screen.getByRole('dialog', { name: '重命名' + label }),
  );
  const input = popover.getByRole('textbox', { name: label });
  fireEvent.keyDown(input, { key: 'Delete' });
  fireEvent.change(input, { target: { value } });
  fireEvent.click(popover.getByRole('button', { name: '保存' }));
};

describe('direct manipulation in the desktop editor', () => {
  it('selects a node from its context menu without opening a drawer or deleting it by keyboard', async () => {
    const api = readyProject();
    render(editor);
    await readyEngineeringCanvas();
    const node = screen.getByRole('button', { name: '交付确认（履约确认）' });
    fireEvent.contextMenu(node);
    const menu = within(
      await screen.findByRole('menu', { name: '交付确认的操作' }),
    );
    fireEvent.click(menu.getByRole('menuitem', { name: '选择对象' }));
    expect(entityActions().getByText('交付确认')).toBeVisible();
    for (const key of ['Delete', 'Backspace']) fireEvent.keyDown(node, { key });
    expect(node).toHaveAttribute('aria-pressed', 'true');
    expect(api.calls.persistence).toHaveLength(0);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('routes edge labels, cardinality and deletion through the same undo stack and restores the route', async () => {
    const document = createDesktopFixture();
    // Use a supporting reference so deleting it leaves the fulfillment pair intact.
    document.rules = [];
    const modelEdge = {
      type: 'relationship',
      kind: 'references',
      id: 'relation.supporting-agreement',
      sourceRef: '6f95bdde-3c9e-530c-a110-0eb3b699638a',
      targetRef: '35f8cb1d-50ea-5a11-a3d0-20b967bfd12a',
      label: '合同依据',
    } as const;
    document.relationships.push(modelEdge);
    const api = readyProject(document);
    const { container } = render(editor);
    await readyEngineeringCanvas();
    const edge = () =>
      container.querySelector(`[data-edge-id="${modelEdge.id}"]`);
    const hit = () =>
      container.querySelector(`[data-edge-hit="${modelEdge.id}"]`)!;
    const saved = () =>
      api.calls.persistence
        .at(-1)
        ?.document.relationships.find((edge) => edge.id === modelEdge.id);
    const route = hit().getAttribute('points');
    fireEvent.click(hit());
    expect(edge()).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('dialog')).toBeNull();
    rename('关系名称', '交付验收依据');
    await act(async () => undefined);
    expect(saved()?.label).toBe('交付验收依据');
    const source = relationActions().getByRole('combobox', {
      name: '起点基数',
    });
    const target = relationActions().getByRole('combobox', {
      name: '终点基数',
    });
    chooseOption(source, '1');
    chooseOption(source, '1..*');
    chooseOption(target, '0..1');
    await act(async () => undefined);
    expect(source).toHaveTextContent('1..*');
    expect(target).toHaveTextContent('0..1');
    expect(saved()).toMatchObject({
      sourceCardinality: { min: 1, max: 'many' },
      targetCardinality: { min: 0, max: 1 },
    });
    expect(api.calls.persistence).toHaveLength(4);
    fireEvent.click(
      relationActions().getByRole('button', { name: '删除关系' }),
    );
    await act(async () => undefined);
    expect(saved()).toBeUndefined();
    expect(edge()).toBeNull();
    expect(screen.queryByRole('group', { name: '关系操作' })).toBeNull();
    const notice = (await screen.findByText('已删除关系')).closest(
      '[data-sonner-toast]',
    );
    expect(notice).not.toBeNull();
    fireEvent.click(
      within(notice as HTMLElement).getByRole('button', { name: '撤回' }),
    );
    await act(async () => undefined);
    expect(saved()?.label).toBe('交付验收依据');
    expect(hit()).toHaveAttribute('points', route);
    fireEvent.keyDown(window, { key: 'z', metaKey: true, shiftKey: true });
    await act(async () => undefined);
    expect(edge()).toBeNull();
    expect(api.calls.persistence).toHaveLength(7);
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    await act(async () => undefined);
    fireEvent.click(hit());
    fireEvent.keyDown(hit(), { key: 'Delete' });
    await act(async () => undefined);
    expect(edge()).toBeNull();
    expect(api.calls.persistence).toHaveLength(9);
  });

  it('renames the selected entity and keeps the assigned role read-only', async () => {
    const fixture = createDesktopFixture();
    const request = fixture.entities.find(
      (e) => e.id === '9f790b4d-f91f-59f1-afa0-5408679f49dd',
    )!;
    const api = readyProject(fixture);
    render(editor);
    await readyCanvas();
    expect(screen.queryByRole('group', { name: '画布工具' })).toBeNull();
    chooseWorkbenchAction('展开伴随图');
    const businessCanvas = within(
      await screen.findByRole('complementary', { name: '伴随四色图' }),
    );
    const requestName = '交付请求（履约请求）';
    const businessNode = businessCanvas.getByRole('button', {
      name: requestName,
    });
    expect(businessNode).toBeVisible();
    fireEvent.click(businessNode);
    expect(businessNode).toHaveAttribute('aria-pressed', 'true');
    expect(
      businessCanvas.queryByRole('button', { name: '重命名对象名称' }),
    ).toBeNull();
    expect(api.calls.persistence).toHaveLength(0);

    await readyEngineeringCanvas();
    const canvas = within(screen.getByLabelText('履约模型画布'));
    const requestNode = canvas.getByRole('button', { name: requestName });
    expect(requestNode).toBeVisible();
    expect(requestNode).toHaveAttribute('aria-pressed', 'true');
    const badge = within(requestNode).getByLabelText('责任角色：供应方');
    expect(badge).toHaveTextContent('供应方');
    expect(badge).not.toHaveAttribute('tabindex');
    expect(canvas.queryByRole('button', { name: /切换责任角色/ })).toBeNull();
    rename('对象名称', '设备交付请求');
    await act(async () => undefined);
    const savedRequest = () =>
      api.calls.persistence
        .at(-1)!
        .document.entities.find((e) => e.id === request.id)!;
    expect(savedRequest()).toMatchObject({
      label: '设备交付请求',
      name: request.name,
      key: request.key,
    });
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    await act(async () => undefined);
    expect(savedRequest().label).toBe(request.label);
    expect(entityActions().getByText(request.label)).toBeVisible();
    fireEvent.keyDown(window, { key: 'z', metaKey: true, shiftKey: true });
    await act(async () => undefined);
    expect(savedRequest().label).toBe('设备交付请求');
    expect(entityActions().getByText('设备交付请求')).toBeVisible();
  });

  it('jumps from the selection bar to a participating story without leaving engineering', async () => {
    readyProject(createDesktopStoryFixture());
    render(editor);
    await selectCanvasFlow();
    showBusiness();
    const story = await showStoryDetails();
    expect(
      await story.findByRole('article', { name: '业务单据' }),
    ).toBeVisible();

    await readyEngineeringCanvas();
    fireEvent.click(
      screen.getByRole('button', { name: /^交付请求（履约请求）/ }),
    );
    expect(
      screen
        .getByRole('region', { name: '业务故事' })
        .querySelector('[aria-current="step"]'),
    ).toHaveAttribute('data-story-step', '1');
    fireEvent.keyDown(
      entityActions().getByRole('button', { name: '定位关联故事' }),
      { key: 'Enter' },
    );
    fireEvent.click(
      await screen.findByRole('menuitem', { name: /采购履约流 · 第 2 步/ }),
    );
    expect(screen.getByRole('button', { name: '返回业务视角' })).toBeVisible();
    expect(
      screen
        .getByRole('region', { name: '业务故事' })
        .querySelector('[aria-current="step"]'),
    ).toHaveAttribute('data-story-step', '2');
    expect(screen.queryByRole('dialog', { name: '链式联调' })).toBeNull();
  });

  it('opens the selected participant in the glossary and requires confirmation to delete it', async () => {
    const doc = createDesktopFixture();
    const template = doc.entities.find(
      ({ category, kind }) => category === 'participant' && kind === 'party',
    )!;
    const party = {
      ...template,
      id: 'e2f4752e-65ff-4898-930a-b65abf6323cc',
      label: '备选供应商',
      name: 'Alternate Supplier',
      key: 'party.alternate-supplier',
    };
    doc.entities.push(party);
    const api = readyProject(doc);
    const { container } = render(editor);
    await readyEngineeringCanvas();
    fireEvent.click(container.querySelector(`[data-node-id="${party.id}"]`)!);
    const trigger = entityActions().getByRole('button', {
      name: '查看概念词典',
    });
    trigger.focus();
    fireEvent.click(trigger);
    const glossary = within(await findGlossary());
    const term = glossary.getByRole('heading', {
      name: party.label,
    });
    await waitFor(() => expect(term).toHaveFocus());
    expect(glossary.queryByRole('button', { name: '查看故事' })).toBeNull();
    fireEvent.click(glossary.getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(trigger).toHaveFocus());
    fireEvent.keyDown(
      entityActions().getByRole('button', { name: '更多操作' }),
      { key: 'ArrowDown' },
    );
    fireEvent.click(await screen.findByRole('menuitem', { name: '删除对象' }));
    const confirm = within(
      await screen.findByRole('alertdialog', {
        name: `删除「${party.label}」？`,
      }),
    );
    expect(api.calls.persistence).toHaveLength(0);
    fireEvent.click(confirm.getByRole('button', { name: '删除对象' }));
    await act(async () => undefined);
    expect(
      api.calls.persistence
        .at(-1)
        ?.document.entities.some(({ id }) => id === party.id),
    ).toBe(false);
    expect(screen.queryByRole('group', { name: '对象操作' })).toBeNull();
  });

  it('looks up a business boundary from its context menu while another object is selected', async () => {
    const model = createDesktopFixture();
    const boundary = model.entities.find(
      ({ category }) => category === 'context',
    )!;
    const api = readyProject(model);
    const { container } = render(editor);
    await readyEngineeringCanvas();
    const agreement = screen.getByRole('button', { name: /^采购协议（/ });
    fireEvent.click(agreement);
    const group = container.querySelector(
      `[data-context-id="${boundary.id}"]`,
    )!;
    fireEvent.contextMenu(group);
    fireEvent.click(
      await screen.findByRole('menuitem', { name: '查看概念词典' }),
    );
    const glossary = within(await findGlossary());
    expect(
      glossary.getByRole('heading', { name: boundary.label }),
    ).toBeVisible();
    fireEvent.click(glossary.getByRole('button', { name: '关闭' }));
    expect(agreement).toHaveAttribute('aria-pressed', 'true');
    expect(api.calls.persistence).toHaveLength(0);
  });
});
