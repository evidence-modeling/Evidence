import { compileSource } from '@evidence/compiler';
import { createModelSession } from '@evidence/model-session';
import { createEmptyDomainModel } from '@evidence/schema';

const catalog = `const domain = Context("课程业务", {kind:"domain"})
const school = Party("溪桥课堂", {domain:domain})`;
const sales = `${catalog}
const sales = Context("销售", {kind:"contract"})
const b = Role(sales,"买方",{kind:"party"})
const s = Role(sales,"卖方",{kind:"party"})
Assign(school,s)
Assign(Person("小林",{domain:domain}),b)
Contract(sales,"购课协议",{buyer:b,seller:s,subject:Product("系统设计入门",{domain:domain})})`;

// Only the host supplies the recorded original. EML may append to it, not create it.
export function recordedCourse(
  title: string,
  channel?: { kind: string; label: string },
) {
  const model = createEmptyDomainModel();
  const session = createModelSession({ document: model });
  const scope = { contexts: 'all', createContexts: true } as const;
  const definitions = channel
    ? `${catalog}
const pre = Context("课程询报价",{kind:"pre_contract"})
const issuer = Role(pre,"发起方",{kind:"party"})
Assign(school,issuer)
Channel(pre,"${channel.label}",{kind:"${channel.kind}",issuer:issuer,subjectMatter:"service"})`
    : sales;
  const compiled = compileSource(definitions, {
    model,
    base: session.version(),
    scope,
  });
  if (compiled.status !== 'ready') throw Error(JSON.stringify(compiled));
  const result = session.preparePlan(compiled.plan, scope);
  if (result.status !== 'prepared') throw Error(JSON.stringify(result));
  const document = {
    ...result.document,
    stories: [...result.document.stories],
  };
  const ref = (name: string) =>
    document.entities.find((e) => e.label === name)!.id;
  document.stories.push({
    type: 'story',
    id: 'course-record',
    kind: 'primary',
    title,
    contextRef: ref(channel ? '课程询报价' : '销售'),
    inputs: {},
    scenes: [
      {
        id: 'main',
        title,
        steps: [
          {
            kind: 'operation',
            operation: { action: 'create' },
            id: 'original',
            sequence: 1,
            actorRef: ref(channel ? '发起方' : '买方'),
            ...(!channel && { targetActorRef: ref('卖方') }),
            activity: channel ? '首次发出' : '首次签约',
            objectRef: ref(channel?.label ?? '购课协议'),
            asOf: '2026-08-01T09:00:00+08:00',
            basedOn: [],
            values: channel ? { expired_at: '2026-08-02T09:00:00+08:00' } : {},
          },
        ],
      },
    ],
  });
  return document;
}

export const missingSigningClock = `const sales = FindContext("销售")
const agreement = FindEvidence(sales,"购课协议")
const flow = FindStory("签约")
Create(flow,agreement,{id:"signed",actor:FindRole(sales,"买方"),target:FindRole(sales,"卖方"),activity:"签约"})`;
