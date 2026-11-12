import { add } from './math.js';

export function report(values: number[]): string {
  return `total=${values.reduce((acc, v) => add(acc, v), 0)}`;
}
