import assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';
import { affectedTests, importsOf, type ImpactFs } from '../extension/src/tests/impact.ts';
import { formatRun, locateInStack, parseJestJson, parseJUnit, parseTrx } from '../extension/src/tests/results.ts';
import { decodeEntities, findAll, parseXml } from '../extension/src/tests/xml.ts';

test('xml: attributes, entities, CDATA, namespaces, self-closing', () => {
  const doc = parseXml('<?xml version="1.0"?><!-- c --><a:root xmlns:a="x"><b k="1 &lt; 2" q=\'>\'/><b><![CDATA[<raw>]]> &amp; text</b></a:root>');
  const bs = findAll(doc, 'b');
  assert.equal(bs.length, 2);
  assert.equal(bs[0].attrs.k, '1 < 2');
  assert.equal(bs[0].attrs.q, '>');
  assert.equal(bs[1].text, '<raw> & text');
  assert.equal(findAll(doc, 'root').length, 1);
  assert.equal(decodeEntities('&#65;&#x42;'), 'AB');
});

const PYTEST_XML = `<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="pytest" errors="0" failures="1" skipped="1" tests="3" time="0.05">
<testcase classname="test_calc" name="test_add" file="test_calc.py" line="3" time="0.001" />
<testcase classname="test_calc" name="test_bad" file="test_calc.py" line="11" time="0.002"><failure message="AssertionError: assert 'unknown' == 'bob'">test_calc.py:14: in test_bad
    assert UserService().get_user(2) == "bob"
E   AssertionError: assert 'unknown' == 'bob'</failure></testcase>
<testcase classname="test_calc" name="test_skip" file="test_calc.py" line="20" time="0"><skipped type="pytest.skip" message="not now">skip</skipped></testcase>
</testsuite></testsuites>`;

test('parseJUnit: pytest xunit1 report', () => {
  const cases = parseJUnit(PYTEST_XML);
  assert.deepEqual(cases.map((c) => c.status), ['passed', 'failed', 'skipped']);
  assert.equal(cases[1].name, 'test_calc::test_bad');
  assert.equal(cases[1].file, 'test_calc.py');
  assert.match(cases[1].message ?? '', /assert 'unknown' == 'bob'/);
  assert.deepEqual(locateInStack(cases[1].stack ?? '', '/repo', 'linux'), { file: 'test_calc.py', line: 14 });
});

const NODE_XML = `<?xml version="1.0" encoding="utf-8"?>
<testsuites>
\t<testcase name="add returns the sum" time="0.000614" classname="test" file="D:\\repo\\test\\math.test.js"/>
\t<testcase name="deliberately fails" time="0.002" classname="test" file="D:\\repo\\test\\math.test.js">
\t\t<failure type="testCodeFailure" message="Expected values to be strictly equal:&#xA;&#xA;4 !== 5&#xA;">
[Error [ERR_ASSERTION]: Expected values to be strictly equal:

4 !== 5
] {
  stack: 'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\\n' +
    '    at TestContext.&lt;anonymous&gt; (file:///D:/repo/test/math.test.js:11:10)\\n' +
    '    at Test.runInAsyncScope (node:async_hooks:214:14)\\n',
}
\t\t</failure>
\t</testcase>
</testsuites>`;

test('parseJUnit: node --test junit report', () => {
  const cases = parseJUnit(NODE_XML);
  assert.equal(cases.length, 2);
  assert.equal(cases[0].name, 'add returns the sum');
  assert.equal(cases[1].status, 'failed');
  assert.match(cases[1].message ?? '', /strictly equal/);
  assert.deepEqual(locateInStack(cases[1].stack ?? '', 'D:\\repo', 'win32'), { file: 'test/math.test.js', line: 11 });
});

const TRX = `<?xml version="1.0" encoding="utf-8"?>
<TestRun id="1" xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">
  <Results>
    <UnitTestResult testName="Fixture.Tests.CalculatorTests.Add_ReturnsSum" outcome="Passed" duration="00:00:00.0012345" />
    <UnitTestResult testName="Fixture.Tests.CalculatorTests.Add_DeliberatelyFails" outcome="Failed" duration="00:00:00.0100000">
      <Output><ErrorInfo><Message>Assert.Equal() Failure: Values differ
Expected: 5
Actual:   4</Message><StackTrace>   at Fixture.Tests.CalculatorTests.Add_DeliberatelyFails() in D:\\repo\\tests\\CalculatorTests.cs:line 16
   at System.Reflection.MethodBaseInvoker.InterpretedInvoke_Method(Object obj, IntPtr* args)</StackTrace></ErrorInfo></Output>
    </UnitTestResult>
    <UnitTestResult testName="Fixture.Tests.CalculatorTests.Skipped" outcome="NotExecuted" />
  </Results>
</TestRun>`;

test('parseTrx: outcomes, messages and stack location', () => {
  const cases = parseTrx(TRX);
  assert.deepEqual(cases.map((c) => c.status), ['passed', 'failed', 'skipped']);
  assert.equal(cases[0].durationMs, 1);
  assert.match(cases[1].message ?? '', /Values differ/);
  assert.deepEqual(locateInStack(cases[1].stack ?? '', 'D:\\repo', 'win32'), { file: 'tests/CalculatorTests.cs', line: 16 });
});

const JEST_JSON = JSON.stringify({
  numFailedTests: 1,
  testResults: [
    {
      name: '/repo/src/math.test.ts',
      status: 'failed',
      message: '',
      assertionResults: [
        { fullName: 'add adds two numbers', title: 'adds two numbers', status: 'passed', failureMessages: [], location: { line: 5, column: 3 } },
        {
          fullName: 'add deliberately fails',
          status: 'failed',
          failureMessages: ['\u001b[31mAssertionError: expected 4 to be 5\u001b[39m\n    at /repo/src/math.test.ts:10:23\n    at node_modules/vitest/dist/x.js:1:1'],
          location: { line: 9, column: 3 },
        },
        { fullName: 'todo thing', status: 'todo', failureMessages: [] },
      ],
    },
    { name: '/repo/src/broken.test.ts', status: 'failed', message: 'SyntaxError: Unexpected token', assertionResults: [] },
  ],
});

test('parseJestJson: vitest/jest report with suite error and ANSI', () => {
  const { cases, errors } = parseJestJson(JEST_JSON);
  assert.deepEqual(cases.map((c) => c.status), ['passed', 'failed', 'skipped']);
  assert.equal(cases[1].message, 'AssertionError: expected 4 to be 5');
  assert.equal(cases[1].line, 9);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /broken\.test\.ts: SyntaxError/);
});

test('formatRun: counts first, failures only, stack capped at 15 lines', () => {
  const stack = ['E   boom', ...Array.from({ length: 30 }, (_, i) => `  frame ${i} at test_x.py:${i + 1}`)].join('\n');
  const text = formatRun(
    {
      runner: 'pytest',
      durationMs: 1234,
      errors: [],
      cases: [
        { name: 'test_x.py::ok', status: 'passed' },
        { name: 'test_x.py::bad', status: 'failed', file: 'test_x.py', line: 7, message: 'boom', stack },
      ],
    },
    '/repo',
  );
  const lines = text.split('\n');
  assert.equal(lines[0], 'pytest: 1 passed, 1 failed, 0 skipped in 1.2 s');
  assert.ok(text.includes('FAIL test_x.py::bad  test_x.py:7'));
  assert.ok(!text.includes('::ok'));
  // 15 stack lines shown (the "E   boom" line plus 14 frames), the rest summarised.
  assert.equal(lines.filter((l) => l.startsWith('    ') && !l.includes('more lines')).length, 15);
  assert.equal(lines.filter((l) => l.includes('frame ')).length, 14);
  assert.match(text, /… 16 more lines/);
});

test('importsOf: python and JS forms', () => {
  assert.deepEqual(importsOf('t.py', 'import os, json as j\nfrom calc import add\nfrom . import util\n'), ['calc', 'calc.add', '.', '.util', 'os', 'json']);
  const js = importsOf('a.ts', `import { a } from './a.js';\nimport './side';\nconst b = require("../b");\nexport * from './c';\nconst d = await import('./d');\nimport x from 'pkg';`);
  assert.deepEqual(js, ['./a.js', './side', '../b', './c', './d', 'pkg']);
});

test('affectedTests: direct, transitive and unrelated', () => {
  const root = path.resolve('/w');
  const files: Record<string, string> = {
    [path.join(root, 'src/math.ts')]: 'export const add = 1;',
    [path.join(root, 'src/report.ts')]: "import { add } from './math.js';",
    [path.join(root, 'src/other.ts')]: 'export const o = 1;',
    [path.join(root, 'src/report.test.ts')]: "import { r } from './report.js';",
    [path.join(root, 'src/other.test.ts')]: "import { o } from './other';",
    [path.join(root, 'calc.py')]: 'def add(): pass',
    [path.join(root, 'test_calc.py')]: 'from calc import add',
    [path.join(root, 'test_misc.py')]: 'import os',
  };
  const fs: ImpactFs = { read: (p) => files[path.resolve(p)], exists: (p) => path.resolve(p) in files };
  const jsTests = [path.join(root, 'src/report.test.ts'), path.join(root, 'src/other.test.ts')];
  assert.deepEqual(affectedTests(jsTests, [path.join(root, 'src/math.ts')], root, fs), [jsTests[0]]);
  assert.deepEqual(affectedTests(jsTests, [jsTests[1]], root, fs), [jsTests[1]]);
  const pyTests = [path.join(root, 'test_calc.py'), path.join(root, 'test_misc.py')];
  assert.deepEqual(affectedTests(pyTests, [path.join(root, 'calc.py')], root, fs), [pyTests[0]]);
});
