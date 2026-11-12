// @ts-check
import { add } from './math.js';

/** @param {number[]} values */
export function report(values) {
  return `total=${values.reduce((acc, v) => add(acc, v), 0)}`;
}
