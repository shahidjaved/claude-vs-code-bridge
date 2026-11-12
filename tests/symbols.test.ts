import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanContainerName, cleanSymbolName, flattenSymbols, resolveSymbol, type SymbolNode } from '../extension/src/util/symbols.ts';

const node = (name: string, kind: string, line: number, children: SymbolNode[] = []): SymbolNode => ({
  name,
  kind,
  selectionStart: { line, character: 4 },
  rangeStart: { line, character: 0 },
  rangeEnd: { line: line + 5, character: 0 },
  children,
});

const tree: SymbolNode[] = [
  node('add', 'Function', 0),
  node('UserService', 'Class', 4, [node('__init__', 'Method', 5), node('get_user', 'Method', 8)]),
  node('AdminService', 'Class', 20, [node('get_user', 'Method', 22)]),
  node('Calculator', 'Class', 30, [node('Add(int, int)', 'Method', 31), node('Add(double, double)', 'Method', 35)]),
];

test('cleanSymbolName strips params and generics', () => {
  assert.equal(cleanSymbolName('Add(int, int)'), 'Add');
  assert.equal(cleanSymbolName('List<T>'), 'List');
  assert.equal(cleanSymbolName(' get_user '), 'get_user');
});

test('cleanContainerName normalizes server-specific containers', () => {
  assert.equal(cleanContainerName('in Calculator (project Fixture)'), 'Calculator');
  assert.equal(cleanContainerName('Ns::Outer'), 'Ns.Outer');
  assert.equal(cleanContainerName(undefined), '');
});

test('flattenSymbols builds qualified names', () => {
  const names = flattenSymbols(tree).map((s) => s.qualifiedName);
  assert.ok(names.includes('UserService.get_user'));
  assert.ok(names.includes('Calculator.Add'));
});

test('resolves exact qualified name', () => {
  const r = resolveSymbol(tree, 'UserService.get_user');
  assert.equal(r.status, 'found');
  if (r.status === 'found') assert.equal(r.symbol.node.selectionStart.line, 8);
});

test('resolves unique plain name', () => {
  const r = resolveSymbol(tree, 'add');
  assert.equal(r.status, 'found');
});

test('reports ambiguity with candidates', () => {
  const r = resolveSymbol(tree, 'get_user');
  assert.equal(r.status, 'ambiguous');
  if (r.status === 'ambiguous') assert.deepEqual(r.candidates.map((c) => c.qualifiedName).sort(), ['AdminService.get_user', 'UserService.get_user']);
});

test('overloads with the same qualified name resolve to the first', () => {
  const r = resolveSymbol(tree, 'Calculator.Add');
  assert.equal(r.status, 'found');
  if (r.status === 'found') assert.equal(r.symbol.node.selectionStart.line, 31);
});

test('accepts :: and # separators and trailing ()', () => {
  assert.equal(resolveSymbol(tree, 'UserService::get_user').status, 'found');
  assert.equal(resolveSymbol(tree, 'UserService#get_user()').status, 'found');
});

test('case-insensitive fallback', () => {
  assert.equal(resolveSymbol(tree, 'userservice.GET_USER').status, 'found');
});

test('not found returns suggestions', () => {
  const r = resolveSymbol(tree, 'get_usr');
  assert.equal(r.status, 'not_found');
  const r2 = resolveSymbol(tree, 'user');
  if (r2.status === 'not_found') assert.ok(r2.suggestions.length > 0);
});
