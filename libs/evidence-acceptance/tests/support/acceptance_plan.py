"""Resolve an Evidence publication without importing the TypeScript compiler."""

import json
from urllib.parse import quote


def encoded(value):
    return quote(value, safe="~!*'()")


def checks(step):
    status = step['status']
    yield 'response.status', 'status', status, None
    for path, value in step['assertions'].items():
        yield 'response.json.equal', 'json-equal', value, path
    for expected, key in [(True, 'requiredLinkRels'), (False, 'forbiddenLinkRels')]:
        for rel in step.get(key, []):
            yield 'response.hypermedia', 'link', expected, rel
    if status >= 400:
        yield 'response.problem', 'problem', status, 'status'
        for key in ['type', 'title', 'code', 'detail', 'instance']:
            yield 'response.problem', 'problem', True, key
    if 'responseSchemaRef' in step:
        yield 'response.schema', 'schema', step['responseSchemaRef'], None
    if step.get('requiresLocation') or status in (201, 202):
        yield 'response.location', 'location', True, None
    if 'generatedId' in step:
        yield 'response.identity', 'identity', step['generatedId'], None
    if 'expectedAllow' in step:
        for method in step['expectedAllow']:
            yield 'response.allow', 'allow', True, method
        yield 'response.allow', 'allow', False, step['route']['method']
    if step.get('stepKind') in ('aggregate_read', 'domain_write') and status < 300:
        yield 'response.etag', 'etag', 'strong', None
    if 'ifMatchFrom' in step:
        yield 'request.if-match', 'if-match', 'stale' if step.get('staleIfMatch') else 'current', step['ifMatchFrom']
        if status < 300:
            yield 'response.etag', 'etag', 'advanced', step['ifMatchFrom']
    if step.get('conditionalGet'):
        for key, value in [('initial-status', 200), ('initial-etag', True), ('empty-representation', True)]:
            yield 'request.conditional-get', 'conditional-get', value, key
    if 'idempotencyMode' in step:
        yield 'request.idempotency', 'idempotency', step.get('idempotencyInitialStatus', status), 'initial-status'
        if step['idempotencyMode'] == 'replay':
            yield 'request.idempotency', 'idempotency', 'same', 'location'
            yield 'request.idempotency', 'idempotency', 'same-if-present', 'identity'
    if 'raceCount' in step:
        yield 'request.concurrent', 'concurrent', 1, 'winners'
        yield 'request.concurrent', 'concurrent', step['raceCount'] - 1, 'conflicts'
    if 'asyncPoll' in step:
        yield 'response.poll', 'poll', 200, None
        for result in step['asyncPoll']['results']:
            yield 'response.poll', 'poll', 200, result['name']


def obligations(flow, step):
    prefix = f"{encoded(flow['id'])}/{encoded(step['occurrenceId'])}/"
    for capability, kind, expected, target in checks(step):
        assertion = dict(kind=kind, expected=expected)
        origin = dict(step['provenance'])
        key = prefix + encoded(kind)
        if target is not None:
            assertion['target'] = target
            key += '/' + encoded(target)
        if origin.get('purpose') == 'negative':
            case = flow.get('counterexample', {})
            origin['caseId'] = case.get('counterexampleId', flow['id'])
            rule = case.get('ruleRef', step['assertions'].get('$.failedRuleRef'))
            if rule:
                origin['ruleRef'] = rule
        if kind == 'json-equal':
            name = json.JSONDecoder().raw_decode(target[2:])[0] if target.startswith('$["') else target[2:].split('.')[0].split('[')[0]
            field = step.get('fields', {}).get(name)
            if field:
                origin['field'] = field
                if 'ruleRef' in field:
                    origin['ruleRef'] = field['ruleRef']
        yield dict(flowId=flow['id'], occurrenceId=step['occurrenceId'], operationId=step['route']['operationId'],
                   obligationId=key, assertion=assertion, origin=origin, requires=[capability])


def resolve_plan(plan):
    data = plan['data']
    if 'stepDefinitions' not in data or 'obligations' in data:
        raise ValueError('Obsolete plan. Run evidence export.')

    def lookup(rows, ref):
        if type(ref) is not int or not 0 <= ref < len(rows):
            raise ValueError('Invalid plan reference')
        return rows[ref]

    definitions = []
    for row in data['stepDefinitions']:
        step = dict(row)
        step.update(lookup(data['operations'], step.pop('operationRef')))
        step.update(lookup(data['assertionSets'], step.pop('assertionSetRef')))
        definitions.append(step)
    flows = {}
    rows = []
    for item in data['flows']:
        flow = dict(item)
        prefix = flow.pop('prefix', None)
        steps = []
        if prefix:
            base = flows[prefix['flowRef']]['steps']
            if not 0 < prefix['stepCount'] <= len(base):
                raise ValueError('Invalid prefix length')
            steps = base[:prefix['stepCount']]
        steps.extend(lookup(definitions, ref) for ref in flow['steps'])
        flow['steps'] = steps
        if flow['id'] in flows:
            raise ValueError('Duplicate flow')
        flows[flow['id']] = flow
        for step in steps:
            rows.extend(obligations(flow, step))
    return {**plan, 'data': {**data, 'flows': list(flows.values()), 'obligations': rows}}
