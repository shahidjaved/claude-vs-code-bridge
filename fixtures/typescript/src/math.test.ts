import { describe, expect, it } from 'vitest';
import { add, Calculator } from './math.js';

describe('add', () => {
  it('adds two numbers', () => {
    expect(add(2, 3)).toBe(5);
  });

  it('deliberately fails', () => {
    expect(add(2, 2)).toBe(5);
  });
});

describe('Calculator', () => {
  it('accumulates', () => {
    const c = new Calculator();
    c.push(2);
    expect(c.push(3)).toBe(5);
  });
});
