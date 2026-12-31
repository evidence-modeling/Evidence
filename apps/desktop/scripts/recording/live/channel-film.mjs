import assert from 'node:assert/strict';
import { cp, readFile, copyFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { selectComposedStory, documentStep } from '../actions/subscription.mjs';
import { focusStep } from '../actions/story.mjs';
import { openRenameForm } from '../../../tests/parity/rename.mjs';
import { verifyExport } from '../runtime/acceptance.mjs';
import {
  withDesktop,
  openEditor,
  enterEngineering,
  enterBusiness,
  waitForDeliveryCheck,
} from '../runtime/desktop.mjs';
import { director } from '../runtime/director.mjs';
import { createRun, summary } from '../runtime/manifest.mjs';
import { checkEncoder } from '../runtime/media.mjs';
import { snapshotDigests } from '../runtime/snapshots.mjs';
import { operationsOf } from '../runtime/sources.mjs';
import {
  demoWorkspace,
  treeDigest,
  fileDigest,
} from '../runtime/workspace.mjs';
import { normalizedFacts } from './boundary.mjs';
import { facts } from './review.mjs';
import { button } from './settings.mjs';
import { cues, opening } from './channel-film-cues.mjs';

export { cues };
const model = (workspace) => path.join(workspace, '.evidence/model');
const read = async (file) => JSON.parse(await readFile(file, 'utf8'));
const old = ['journey-subscribe-third-party', 'journey-subscribe-prepaid'];
const grant = '内容提供方出具《阅读权限开通回执》';
const payment = '订阅方登记《订阅款到账确认》';
const delivery = (page) => waitForDeliveryCheck(page, 60000);

// Resolve generated IDs from the saved role binding, never from the assistant's reply.
export function channel(before, after) {
  const original = normalizedFacts(before),
    current = normalizedFacts(after);
  for (const [file, item] of Object.entries(original)) {
    assert.deepEqual(current[file], item, 'Original model changed: ' + file);
  }
  const items = Object.values(current);
  const byId = (id) => {
    const hits = items.filter((x) => x.id === id);
    assert.equal(hits.length, 1, id);
    return hits[0];
  };
  const routes = items.filter(
    (item) =>
      item.type === 'story' &&
      item.composition?.rootStoryRef === 'subscribe-core',
  );
  assert.equal(routes.length, 3);
  const stories = [
    ...old.map(byId),
    routes.find((item) => !old.includes(item.id)),
  ];
  const added = stories[2];
  const binding = added.composition.roleBindings.find(
    (b) => b.slotStepRef === 'subscribe-core#payment-proof-slot',
  );
  const provider = byId(binding.providerStoryId);
  assert.equal(provider.type, 'story');
  assert(!Object.values(original).some((item) => item.id === provider.id));
  const core = byId('subscribe-core');
  assert.equal(core.type, 'story');
  const steps = operationsOf(provider);
  const issued = (step) =>
    step.operation.action === 'create' &&
    byId(step.objectRef).category === 'evidence';
  const proof = steps.find((s) => s.id === binding.returnStepId);
  assert(proof && issued(proof));
  const receipt = byId(proof.objectRef);
  assert.equal(receipt.kind, 'fulfillment_confirmation');
  assert.match(added.title + provider.title + receipt.label, /云桥/);
  const role = Object.values(original).find(
    (i) => i.key === 'role.payment-proof',
  );
  assert(
    items.some(
      (i) =>
        i.kind === 'plays_role' &&
        i.sourceRef === receipt.id &&
        i.targetRef === role.id,
    ),
  );
  const mandate = steps.find(
    (s) => issued(s) && byId(s.objectRef).kind === 'contract',
  );
  const order = steps.find(
    (s) =>
      issued(s) &&
      byId(s.objectRef).kind === 'fulfillment_request' &&
      proof.basedOn?.some(
        (ref) => ref === s.id || ref === `${provider.id}#${s.id}`,
      ),
  );
  const sequence = (s) => s.sequence ?? steps.indexOf(s) + 1;
  assert(
    mandate &&
      order &&
      sequence(mandate) < sequence(order) &&
      sequence(order) < sequence(proof),
  );
  const bill = operationsOf(core).find((s) => s.id === 'bill-1');
  assert(bill && issued(bill) && bill.values.id);
  const context = (story, step) =>
    step.contextRef ?? story.contextRef ?? byId(step.objectRef).contextRef;
  const origin = context(core, bill);
  const payment = context(provider, proof);
  assert(payment && origin && payment !== origin);
  assert.equal(context(provider, mandate), payment);
  assert.equal(context(provider, order), payment);
  assert.equal(proof.values.paid_minor, 3900);
  assert.equal(proof.values.bill_id, bill.values.id);
  const title = (s) =>
    byId(s.actorRef).label + s.activity + '《' + byId(s.objectRef).label + '》';
  return {
    stories,
    mandate: title(mandate),
    order: title(order),
    proof: title(proof),
    receipt,
    proofRef: `subscribe-core/@${binding.alias ?? 'payment-proof-slot'}/${provider.id}#${proof.id}`,
  };
}

const linked = {
  'subscribe-core#open': ['subscribe-core#paid-1'],
  'subscribe-core#grant': ['subscribe-core#open'],
};
async function tour(d, plan) {
  const { stories, receipt, proof, proofRef } = plan;
  const select = async (index) => {
    const story = stories[index];
    const sources =
      index === 2
        ? { 'subscribe-core#paid-1': ['subscribe-core#bill-1', proofRef] }
        : {};
    await selectComposedStory(d, story.id, story.title, {
      ...linked,
      ...sources,
    });
  };
  await d.take(cues[2], async () => {
    for (const index of [0, 1]) {
      await select(index);
      await documentStep(d, grant, '已出具', {
        开通的专栏编号: 'column-system-design',
      });
      await d.hold(2700);
    }
  });
  await d.take(cues[3], async () => {
    await select(2);
    await d.hold(1200);
    await focusStep(d, plan.mandate);
    await d.hold(5700);
    await focusStep(d, plan.order);
  });
  await d.take(cues[4], async () => {
    await focusStep(d, proof);
    const sheet = d.story
      .locator('[aria-current="step"]')
      .getByRole('article', { name: '业务单据' });
    assert.equal(
      await sheet.getAttribute('data-story-receipt-key'),
      'root#payment-proof-slot',
    );
    await sheet.getByText('订阅到账依据', { exact: true }).waitFor();
    const expand = button(sheet, '展开核对');
    if (await expand.isVisible()) await d.click(expand);
    for (const name of ['paid_minor', 'bill_id']) {
      const label = receipt.attributes.find((a) => a.name === name).label;
      const field = sheet.locator(
        `[data-story-field="${name}"] dd button[aria-pressed]`,
      );
      await field.scrollIntoViewIfNeeded();
      await d.check(label, async () => {
        const value = (await field.innerText()).split(
          String.fromCharCode(10),
        )[0];
        assert.match(
          value,
          name === 'paid_minor' ? /^(3900|¥39[.]00)$/ : /^《订阅款申请》$/,
        );
        return value;
      });
      if (d.manifest.mode === 'record') await field.hover({ steps: 16 });
      await d.hold(5400);
    }
  });
  await d.take(cues[5], async () => {
    await documentStep(d, payment, '已登记', {
      到账金额: '¥39.00',
    });
    await d.click(button(d.story, '查看依据'));
    const basis = d.story.getByRole('group', { name: '本句依据' });
    const bill = basis.getByRole('button', { name: / · 订阅款申请$/ });
    await bill.waitFor();
    const role = basis
      .getByRole('button')
      .filter({ hasText: ` · ${receipt.label}` });
    await role.scrollIntoViewIfNeeded();
    await d.hold(5100);
    await d.click(bill);
    await d.story
      .locator('[data-story-step-key="root#bill-1"][aria-current="step"]')
      .waitFor();
    await documentStep(d, '内容提供方发出《订阅款申请》', '已发出', {
      截止时间: '2026年8月11日 09:00 UTC',
    });
  });
  await d.take(cues[6], async () => {
    await documentStep(d, '订阅方提交《专栏开通申请》', '已提交');
    await d.hold(4000);
    await documentStep(d, grant, '已出具', {
      开通的专栏编号: 'column-system-design',
    });
  });
  await focusStep(d, proof);
  await d.take(cues[7], async () => {
    await d.hold(1200);
    await enterEngineering(d.page);
    const contract = d.story
      .locator('[aria-current="step"]')
      .getByRole('region', { name: '工程契约 X 光' });
    await d.check('云桥回执契约', async () => {
      for (const name of ['bill_id', 'paid_minor']) {
        await contract
          .getByRole('region', { name: '字段契约与来源锁' })
          .getByText(name, { exact: true })
          .scrollIntoViewIfNeeded();
        await d.hold(4100);
      }
      return ['bill_id', 'paid_minor'];
    });
  });
  await enterBusiness(d.page);
  await d.check('交付物逐字节同步', async () => {
    await verifyExport(d);
    return true;
  });
}

async function checkpoint(d, plan) {
  const { page, workspace } = d;
  const from = model(workspace);
  const before = await facts(from);
  const [file] = Object.entries(before).find(
    ([, v]) => v.id === plan.receipt.id,
  );
  const label = plan.receipt.label,
    edited = label + '（复核）';
  const waitForLabel = async (name) => {
    const proof = d.story.locator(
      '[data-story-step-key="root#payment-proof-slot"]',
    );
    await focusStep({ page, story: proof });
    await proof
      .getByRole('heading', { level: 4 })
      .filter({ hasText: `《${name}》` })
      .waitFor();
    const end = performance.now() + 30000;
    while ((await read(path.join(from, file))).label !== name) {
      assert(performance.now() < end, 'Checkpoint did not reach disk');
      await delay(120, null, { signal: d.signal });
    }
    await delivery(page);
  };
  await d.check('E09 独立副本术语改名及 Checkpoint 回退', async () => {
    const node = page.locator(`[data-node-id="${plan.receipt.id}"]`);
    const dialog = await openRenameForm(page, node);
    await dialog.getByRole('textbox', { name: '对象名称' }).fill(edited);
    await button(dialog, '保存').click();
    await dialog.waitFor({ state: 'detached' });
    await enterBusiness(page);
    await waitForLabel(edited);
    const changed = await treeDigest(from);
    assert.notEqual(changed, d.manifest.modelDigest);
    await copyFile(
      path.join(from, file),
      path.join(d.runDir, 'evidence/renamed.json'),
    );
    await page.keyboard.press('ControlOrMeta+Z');
    await waitForLabel(label);
    page.setDefaultNavigationTimeout(60000);
    await d.reopen();
    const story = plan.stories[2];
    await selectComposedStory(d, story.id, story.title, linked);
    await waitForLabel(label);
    await copyFile(
      path.join(from, file),
      path.join(d.runDir, 'evidence/reverted.json'),
    );
    assert.deepEqual(
      normalizedFacts(await facts(from)),
      normalizedFacts(before),
      'Not all saved fields were restored',
    );
    return {
      changed,
      reopened: await treeDigest(from),
      allModelFactsRestored: true,
    };
  });
}

async function importOpening({ manifest, runDir }, parent, source) {
  assert.equal(parent.status, 'pending-review');
  assert.equal(parent.appDigest, manifest.appDigest);
  assert.equal(parent.mode, 'record');
  for (const cue of opening) {
    const matches = parent.shots.filter((s) => s.id === cue.id);
    assert.equal(matches.length, 1);
    const [shot] = matches;
    assert.equal(shot.status, 'passed');
    assert.equal(shot.file, 'clips/' + cue.id + '.mp4');
    assert.deepEqual(shot.captions, { zh: cue.zh, en: cue.en });
    const copy = path.join(runDir, shot.file);
    await copyFile(path.join(source, shot.file), copy);
    assert.equal(await fileDigest(copy), shot.video.sha256);
    manifest.shots.push({ ...shot, parentRun: parent.runId });
  }
}

export async function runChannel(source, mode) {
  assert(['verify', 'record'].includes(mode));
  const input = demoWorkspace();
  const parent = await read(path.join(source, 'manifest.json'));
  assert.equal(parent.scene, 'E12');
  assert.equal(parent.runId, path.basename(source));
  assert.equal(parent.generation, 'settled');
  assert.equal(parent.ai, 'live');
  assert(parent.receipts.E12.complete && parent.receipts.E12.saved);
  assert.equal(parent.after, parent.reopened);
  const signal = AbortSignal.timeout(300000);
  const { manifest, runDir, save } = await createRun(
    { id: 'payment-channel' },
    mode,
  );
  console.log(runDir);
  const project = path.join(source, 'evidence/project');
  try {
    if (mode === 'record') manifest.tools = await checkEncoder(signal);
    await withDesktop(
      signal,
      async ({ dashboard, temp, appDigest, appVersion }) => {
        const workspace = path.join(temp, 'subscription');
        await cp(project, workspace, { recursive: true });
        const page = await openEditor(dashboard, workspace).catch(
          async (error) => {
            const editor = dashboard
              .context()
              .pages()
              .find((p) => p !== dashboard);
            if (editor)
              await editor
                .screenshot({
                  path: path.join(runDir, 'diagnostics/launch.png'),
                  timeout: 5000,
                })
                .catch(() => undefined);
            throw error;
          },
        );
        const d = director({ manifest, runDir, page, temp, workspace, signal });
        await delivery(page);
        const plan = channel(
          await facts(model(input)),
          await facts(model(workspace)),
        );
        assert.equal(parent.before, await treeDigest(model(input)));
        Object.assign(manifest, {
          appDigest,
          appVersion,
          ...(await snapshotDigests(workspace)),
          source: {
            task: mode === 'record' ? 'R3' : 'G2',
            snapshot: 'S1',
            evidence: ['E05', 'E09', 'E10', 'E12'],
            parentRun: parent.runId,
            parentDigest: parent.before,
            parentStatus: parent.status,
            storyIds: plan.stories.map(({ id }) => id),
            target: ['本地推演', '仅清单'],
          },
        });
        assert.equal(manifest.modelDigest, parent.after);
        if (mode === 'record') {
          await importOpening(d, parent, source);
          manifest.ai = 'live';
          manifest.generation = 'settled';
          manifest.model = parent.model;
          manifest.receipts = parent.receipts;
          manifest.reopened = parent.reopened;
        }
        await save();
        try {
          await tour(d, plan);
          assert.equal(await treeDigest(model(workspace)), parent.after);
          await checkpoint(d, plan);
          assert.equal(await treeDigest(model(project)), parent.after);
        } catch (error) {
          if (!signal.aborted)
            await page
              .screenshot({ path: path.join(runDir, 'diagnostics/failed.png') })
              .catch(() => undefined);
          throw error;
        }
      },
    );
    manifest.status = 'passed';
  } catch (error) {
    manifest.status = 'failed';
    manifest.failure = summary(error);
    throw error;
  } finally {
    manifest.finishedAt = new Date().toISOString();
    await save();
  }
}
if (import.meta.main) await runChannel(process.argv[2], process.argv[3]);
